<div align="center">

# Поток

**Переносите плейлисты между Spotify и YouTube Music. Импортируйте ссылки Apple Music и сохраняйте копии в CSV.**

[![Release](https://img.shields.io/badge/Potok-v1.4.1-bda8ff?style=for-the-badge)](https://github.com/KirilsCode/potok-local/releases/tag/v1.4.1)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-242430?style=for-the-badge&logo=apple)](https://github.com/KirilsCode/potok-local/releases/download/v1.4.1/Potok-Mac-arm64.zip)
[![Windows](https://img.shields.io/badge/Windows-x64-2266bb?style=for-the-badge)](https://github.com/KirilsCode/potok-local/releases/download/v1.4.1/Potok-Windows-x64.zip)
[![Chrome](https://img.shields.io/badge/Chrome-Extension-24765b?style=for-the-badge&logo=googlechrome&logoColor=white)](https://github.com/KirilsCode/potok-local/releases/download/v1.4.1/Potok-Chrome.zip)

[English](README.en.md)　·　[Сайт](https://kirilscode.github.io/potok-local/)　·　[Быстрый старт](https://kirilscode.github.io/potok-local/install.html)　·　[Данные и ограничения](https://kirilscode.github.io/potok-local/limitations.html)

</div>

> **1.5.0 · Обновление исходного кода**
> Выберите Spotify, YouTube Music, Apple Music или CSV. К сохранённой проверке можно вернуться через историю. После записи «Поток» сверяет ID треков. Отчёт доступен локально вместе с черновиком 14 дней. Перед отправкой проверьте названия треков и ID плейлистов. Ниже доступны сборки 1.4.1.

> **[Что нового · 1.4.1](https://github.com/KirilsCode/potok-local/releases/tag/v1.4.1)**
> Potok Engine сверяет количество треков при чтении и проверяет результат после записи. Отчёт показывает результат по каждой позиции. CSV сохраняет порядок, ID Apple Music и признак недоступности. Диагностика подключений доступна в разделе «Аккаунты».

**Автообновление расширения**

В приложении откройте «Поток → Папка расширения Chrome». На странице chrome://extensions включите режим разработчика и загрузите эту папку через «Загрузить распакованное расширение». При переходе со старой папки отключите предыдущую копию и один раз повторите подключение. При следующих запусках обновлённого приложения файлы заменяются автоматически. Отдельный ZIP обновляется вручную. Оставьте режим разработчика включённым. Если Chrome отключит расширение, включите этот режим и перезагрузите расширение.

[Инструкция со снимками](https://kirilscode.github.io/potok-local/chrome.html)

![Перенос из Spotify в YouTube Music в деморежиме](docs/transfer.png)

| Импорт и экспорт CSV | Синхронизация |
| --- | --- |
| [![Работа с CSV](docs/csv.png)](docs/csv.png) | [![Настройка связок](docs/sync.png)](docs/sync.png) |

## Скачать

Откройте Releases и скачайте Potok-Mac-arm64.zip для Mac с Apple Silicon или Potok-Windows-x64.zip для Windows x64. Распакуйте архив целиком. На Mac откройте Поток.app, на Windows — Potok.exe из распакованной папки.

Сборки подписаны для локального запуска на Mac, публичная подпись и нотариальное заверение отсутствуют. Windows-сборка проверена на целостность архива, запуск на Windows требует отдельной проверки.

## Подключение со скриншотами

[YouTube Music · добавить сессию](https://kirilscode.github.io/potok-local/youtube.html#session) · [Импорт из Chrome](https://kirilscode.github.io/potok-local/youtube.html#once) · [Spotify Free и Premium](https://kirilscode.github.io/potok-local/free.html)

[![Окно подключения музыкальных сервисов](docs/accounts.png)](https://kirilscode.github.io/potok-local/youtube.html)

| [Установка Chrome-расширения](https://kirilscode.github.io/potok-local/chrome.html) | [Spotify Free](https://kirilscode.github.io/potok-local/free.html) | [Spotify Premium](https://kirilscode.github.io/potok-local/premium.html) |
| --- | --- | --- |
| ![Выбор папки](docs/install-folder.png) | ![Связь с расширением](docs/free-code.png) | ![Где найти Client ID](docs/client-id.png) |
| Как распаковать архив и загрузить папку | Как связать аккаунт с «Потоком» | Как создать приложение и настроить вход |

<details>
<summary>Как добавить сессию YouTube Music в Chrome</summary>

[Пять шагов со схемами для macOS и Windows](https://kirilscode.github.io/potok-local/youtube.html#session)

| 1. Открыть Network | 2. Ввести browse |
| --- | --- |
| ![Network](docs/chrome-1.png) | ![Фильтр](docs/chrome-2.png) |
| **3. Проверить статус 200** | **4. Выбрать формат копирования** |
| ![Статус](docs/chrome-3.png) | ![Меню Copy](docs/chrome-4.png) |

**5.** Подтвердите подключение в локальном приложении. Запрос содержит данные входа. Никому его не отправляйте.

![Поле сессии](docs/manual.png)

</details>

## Возможности

- Выбор источника и назначения, экспорт и импорт CSV.
- Поиск совпадений, сравнение версий, ручной выбор и пропуск.
- История, прогресс и продолжение переноса.
- Синхронизация Spotify и YouTube Music по расписанию, пока приложение запущено.
- Чтение публичных плейлистов Apple Music по ссылке без подписки.

## Spotify Premium

В разделе «Аккаунты» выберите Spotify Premium. Для собственного приложения в Development Mode нужен Premium у владельца. Подробности в [инструкции](https://kirilscode.github.io/potok-local/free.html) и [документации Spotify](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security).

1. Создайте приложение Web API в [Spotify Dashboard](https://developer.spotify.com/dashboard). Сохраните Redirect URI `http://127.0.0.1:4317/auth/spotify/callback`.
2. Введите Client ID в «Потоке» и подтвердите доступ в браузере. Client Secret не требуется.
3. Откройте «Меню → Импорт и экспорт CSV», выберите Spotify и свой плейлист. Нажмите «Скачать CSV». Для переноса из файла выберите CSV в разделе «Импорт», укажите назначение и проверьте совпадения.

CSV содержит метаданные и ссылки. Из-за региональных ограничений, удаления, локальных файлов или изменения лицензий отдельные треки могут отсутствовать. Для неполного экспорта YouTube Music проверяйте счётчик перед скачиванием. Интеграция Premium проверена на имитации ответов API, проверка с подпиской ещё предстоит.

## Требования

Для Spotify Free требуется Chrome и расширение из папки spotify-browser. Откройте меню приложения, покажите папку расширения и загрузите её через chrome://extensions в режиме разработчика. В аккаунтах получите код подключения и введите его в расширении.

Для YouTube Music нужен вход в Chrome и сессия через меню «Аккаунты». Пошаговая инструкция доступна в разделе «Помощь». Подключение Google API доступно при настройке собственных OAuth-ключей в .env по примеру .env.example.

Сессии и история хранятся локально в профиле Potok. Приложение обращается к музыкальным платформам для чтения, поиска и записи. Не передавайте файлы профиля и сессии другим людям.

## Ограничения

Браузерные интеграции используют интерфейсы платформ, которые могут измениться. Доступность записи зависит от аккаунта и региона. При неоднозначном совпадении требуется проверка. Если сервис недоступен, сохраните CSV и продолжите позже. Поток не скачивает аудиофайлы.

## Разработка

Нужны Node.js 22+ и Python 3.13 для сборки. Запуск из исходников через npm start, тесты через npm test. Инструкции по упаковке находятся в desktop/README.md. Для запуска Python-модулей из исходников установите зависимости в отдельные окружения согласно инструкциям в приложении и задайте POTOK_APPLE_PYTHON и POTOK_YTMUSIC_PYTHON.

Перед публикацией своих изменений проверьте, что .env, .data, CSV и история не попали в коммит.
