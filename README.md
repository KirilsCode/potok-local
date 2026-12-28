# Поток

Перенос плейлистов между Spotify и YouTube Music. Можно импортировать публичный плейлист Apple Music по ссылке или загрузить CSV.

[English](README.en.md) · [Сайт](https://kirilscode.github.io/potok-local/) · [Что нового в 1.9.8](https://github.com/KirilsCode/potok-local/releases/tag/v1.9.8)

[Предварительная сборка 1.9.15 и список изменений](https://github.com/KirilsCode/potok-local/releases/tag/preview-1.9.15)

## Установка

- На Mac с Apple Silicon скачайте [архив для macOS](https://github.com/KirilsCode/potok-local/releases/download/v1.9.8/Potok-Mac-arm64.zip), распакуйте его и перенесите «Поток.app» в «Программы».
- На Windows x64 скачайте [архив для Windows](https://github.com/KirilsCode/potok-local/releases/download/v1.9.8/Potok-Windows-x64.zip), извлеките всю папку и запустите `Potok.exe`.
- Для Spotify Free подключите [расширение Chrome](https://kirilscode.github.io/potok-local/chrome.html). Для отдельной установки скачайте [ZIP расширения](https://github.com/KirilsCode/potok-local/releases/download/v1.9.8/Potok-Chrome.zip).

Сборка Mac не нотариально заверена Apple. Проверена целостность архива для Windows. Запуск на Windows ещё требует проверки. [Подробная установка](https://kirilscode.github.io/potok-local/install.html)

## Первый перенос

1. Откройте «Меню → Демо», чтобы попробовать Поток без входа. Для собственных плейлистов откройте «Меню → Аккаунты».
2. В «Переносе» выберите источник и назначение, затем нажмите «Проверить совпадения».
3. Разберите спорные треки, перенесите выбранные и сверьте итог в целевом плейлисте. При частичном результате сначала нажмите «Проверить плейлист» в отчёте.

- Подключение [Spotify Free](https://kirilscode.github.io/potok-local/free.html), [Spotify Premium](https://kirilscode.github.io/potok-local/premium.html) и [YouTube Music](https://kirilscode.github.io/potok-local/youtube.html)
- [Первый перенос](https://kirilscode.github.io/potok-local/transfer.html) · [Apple Music](https://kirilscode.github.io/potok-local/apple.html) · [Импорт и экспорт CSV](https://kirilscode.github.io/potok-local/csv.html)
- [Синхронизация](https://kirilscode.github.io/potok-local/sync.html) · [Частые вопросы](https://kirilscode.github.io/potok-local/errors.html) · [Ограничения и восстановление](https://kirilscode.github.io/potok-local/limitations.html)

Поток работает локально и передаёт сведения о треках. Сессии и коды подключения храните у себя. Проверка Spotify Premium проводилась на имитации ответов API.

## Разработка

Для запуска из исходников нужны Node.js 22+ и команда `npm start`. Запустите тесты командой `npm test`. Для сборки нужен Python 3.13. Инструкции по упаковке есть в [desktop/README.md](desktop/README.md).

Для Python-модулей установите зависимости из `requirements-apple.txt` и `requirements-youtube.txt` в отдельные окружения. При необходимости задайте `POTOK_APPLE_PYTHON` и `POTOK_YTMUSIC_PYTHON`. Настройки OAuth перечислены в [примере .env](.env.example). Файлы `.env`, `.data` и личные CSV храните вне Git.
