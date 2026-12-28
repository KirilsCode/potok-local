# P0.12 — браузер внутри Potok и отсутствие перехвата фокуса

Исследование 28.12.2026. Состояние: просмотр исходников и документации, а не проверка реального входа или переносов.

## Что уже известно о Potok

- `spotify-browser/manifest.json` — MV3, background service worker, storage, scripting, alarms и разрешения на конкретные хосты. В `spotify-browser/background.js:67–95` уже создаётся рабочая вкладка с `active: false`, переиспользуется её URL; активную пользователем вкладку расширение не закрывает. Это не доказывает отсутствие активации окна Chrome на всех этапах.
- `desktop/main.cjs:85–99` отправляет разрешённые внешние ссылки в системный браузер через `shell.openExternal`; `public/app.js:1226` инициирует переход при подключении аккаунта. Нужно различать пользовательский вход и самопроизвольное переключение во время фоновой операции.
- Существующая версия Spotify Free зависит от Chrome; менять браузерный движок нельзя считать эквивалентной заменой.

## Сравнение

| Вариант | Плюсы | Ограничения / решение |
|---|---|---|
| Существующий Chrome, работа на фоне | Наименьшая переделка и сохраняется известный интерфейс расширения | Не нужен новый браузер в дистрибутиве. Найти фактический источник смены фокуса. Не активировать рабочий tab/window без явной команды. Проверить поведение при сворачивании и throttling; не обходить браузерные меры безопасности. |
| SwiftUI + WKWebView | Системный WebKit, отдельная сворачиваемая панель в окне Potok; не требует поставки отдельного Chromium | Начиная с macOS 15.4 есть WKWebExtensionController для web extensions. Это не гарантия совместимости Chrome MV3; проект сейчас заявляет macOS 13+. Рассматривать опциональную проверку на 15.4+, не повышать минимальную версию всего приложения без решения. Использовать для разрешённого просмотра, не для встроенной OAuth-авторизации. |
| Electron WebContentsView | Уже есть Chromium в Electron; панель внутри существующей нативной рамки Windows/macOS | Поддержка Chrome extensions неполная. Electron документирует scripting и часть tabs/storage, но используемые Potok tabs.create/get/remove, storage.session и alarms не перечислены как поддерживаемые. Не переносить расширение вслепую. |
| CEF | Встроенный Chromium в нативную оболочку | Дополнительная библиотека Chromium и ресурсы, обновления безопасности и сложность упаковки против цели меньшей сборки. Не выбирать первым. |
| Windows WinUI 3 + WebView2 | Нативная оболочка с системным WebView2 Runtime | Рассматривать только после приёмки macOS, для разрешённого просмотра; не обещать совместимость расширения. |

Chrome Offscreen API не является полноценным скрытым браузером: документация ограничивает документ статическим HTML расширения и набором API. Не использовать как обход требований сервисов.

## Авторизация

OAuth для нативных приложений — внешнее системное средство авторизации с PKCE и callback. В macOS ASWebAuthenticationSession может открывать браузер по умолчанию или Safari. Google запрещает embedded user-agents для OAuth. Не пытаться перенести cookie из обычного браузера, перехватывать пароль, подменять user-agent или обходить запрет входа/квот. Сам встроенный WebView не создаёт доступ к Spotify Personal API без выполнения условий сервиса.

Если пользователь открыл вход явно — активировать окно допустимо. После завершения входа, переносов и повторных запросов переключать окно без явного действия не следует.

## План реализации и принятия решения

1. **P0.12a:** на заглушках и Mac воспроизвести переход фокуса отдельно при авторизации, чтении плейлиста, поиске, записи, retry, завершении, сворачивании. Наблюдать только идентификатор активного приложения и код события, без содержимого страниц и личных данных. Проверить `shell.openExternal`, рабочие tab/window и callback. Не утверждать причину заранее.
2. **P0.12b:** прекратить лишние активации; в native клиенте для необязательных внешних открытий рассмотреть NSWorkspace.OpenConfiguration.activates=false, не применять к интерактивному входу. Не вызывать focus/activate из фонового хода; статус, остановка, ошибки и завершение показывать в Potok без принудительного открытия окна. Никаких принудительных переключений пользовательских окон и профилей.
3. **P0.12c:** минимальный WKWebView-прототип с локальной тестовой HTML-страницей, сворачиваемая панель и изолированное хранилище, HTTPS allowlist для разрешённого публичного просмотра. Сравнить функциональность WebKit plain vs опциональные extension API только на синтетической локальной странице. Не подключать неофициальные endpoints или реальные аккаунты. На Electron — WebContentsView с sandbox/contextIsolation и nodeIntegration=false, если понадобится именно рабочей версии.
4. **P0.12d:** на одинаковых demo-прогонах сравнить размер дистрибутива, суммарный RSS процессов, CPU, время холодного запуска/проверки/записи, ошибочные совпадения, восстановление после остановки. Критерий: 0 неожиданных смен активного приложения за весь прогон, работа при свернутом Potok, не ухудшены точность/порядок/безопасность записи; исключения только запрос явного интерактивного согласия/входа. Нужна проверка на реальном Mac. Не заявлять выигрыша по памяти до замера.

Выбор: сначала исправить фокус в существующем легитимном режиме, затем native WKWebView для разрешённых функций. Не добавлять CEF и не строить второй полный браузер заранее. Возможность полностью заменить Chrome для Spotify Free не подтверждена.

## Документация

- [Apple WKWebView](https://developer.apple.com/documentation/webkit/wkwebview), [WKWebsiteDataStore](https://developer.apple.com/documentation/webkit/wkwebsitedatastore)
- [WebKit 15.4 / Safari 18.4 Web Extension APIs](https://webkit.org/blog/16574/), [WKWebExtensionController](https://developer.apple.com/documentation/webkit/wkwebextensioncontroller)
- [Apple NSWorkspace activates](https://developer.apple.com/documentation/appkit/nsworkspace/openconfiguration/activates)
- [Chrome tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs/), [windows](https://developer.chrome.com/docs/extensions/reference/api/windows), [offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
- [Electron WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view), [security](https://www.electronjs.org/docs/latest/tutorial/security), [extension API support](https://www.electronjs.org/docs/latest/api/extensions)
- [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html), [ASWebAuthenticationSession](https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession), [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies), [Spotify PKCE](https://developer.spotify.com/personal/documentation/web-api/concepts/authorization-code-pkce-flow)
- [CEF](https://github.com/chromiumembedded/cef), [WinUI 3 WebView2](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/webview2)

## P0.12a — проверка фокуса на 6bfc381

- Явное подключение в `public/app.js:880,1226` вызывает `location.assign`. В `desktop/main.cjs:85–99` разрешённые внешние переходы, включая перенаправления и новые окна, передаются `shell.openExternal` без проверки жеста. Браузер может стать активным. Сам Potok показывает окно при запуске и вызывает show/focus при втором запуске.
- Локальная VM с подменой Chrome API в `spotify-browser/background.js` прошла search → tracks с одной ошибкой spotify-hidden-scroll и повтором → playlist → addInsidePlaylist. Одна вкладка создана с active=false, одно обновление только URL, вызовов активации окна нет. После ручной активации вкладки повторный search остановился, closeWorkTab сохранил вкладку. При пустой очереди и тайм-ауте вызывается тот же closeWorkTab. Два теста Spotify worker прошли. Моки не моделируют действие node.click() в player.js и выбор активного приложения системой.

На Mac открыть пустой документ TextEdit и изолированный профиль Chrome с локальными фикстурами без аккаунтов. Отдельно проверить обычное и свёрнутое окно Chrome, активную и неактивную рабочую вкладку. Запустить отложенный сценарий поиска, повтора чтения, имитации записи и завершения очереди, вернуться в TextEdit до первого шага и продолжать ввод. Отмечать только время, этап, смену приложения через NSWorkspace.didActivateApplicationNotification и события Chrome windows.onFocusChanged и tabs.onActivated без URL, заголовков и вводимого текста. Проверять и краткие переключения между этапами. Критерий — TextEdit остаётся активным и ввод не прерывается. Отдельный контроль — явный клик по разрешённой справке и начало OAuth без ввода данных. Сопоставить переключение с вызовом openExternal, созданием вкладки, кликом плеера или закрытием. До воспроизведения поведение браузера сохранить.
