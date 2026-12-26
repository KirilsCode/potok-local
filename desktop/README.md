# Сборка Потока

Сборочная машина — Mac с Apple Silicon, Python 3.13, Node.js 22+ и инструментами разработчика Apple. Из корня проекта в чистой рабочей папке выполните

    mkdir -p .build
    node --test
    python3 desktop/runtime.py
    swift desktop/Icon.swift
    python3 desktop/icon.py
    python3 desktop/build.py
    ditto -c -k --sequesterRsrc --keepParent dist/Поток.app dist/Potok-Mac-arm64.zip

Сборщик проверяет SHA-256 дистрибутивов Electron и Python. Сборка Windows переносимая. Распакуйте весь архив, затем запустите Potok.exe. Версия Mac подписана локально. Публичная подпись и нотариальное заверение не выполнены.

## Релиз на GitHub

Укажите новую версию в `package.json` и `spotify-browser/manifest.json`. Добавьте описание для пользователей в `desktop/releases/vX.Y.Z.md` и отправьте коммит в `main`. Отправка тега `vX.Y.Z` запускает тесты и сборку на GitHub Actions. После проверки архивов процесс публикует релиз с приложением для macOS и Windows, расширением Chrome и контрольными суммами.

Профиль приложения находится в ~/Library/Application Support/Potok на macOS и %APPDATA%/Potok на Windows. Локальная .env и .data хранятся отдельно от дистрибутива. Профиль разработчика в каталоге проекта отдельный. Не запускайте веб-сервер и приложение одновременно на порту 4317. Для работы по расписанию приложение должно оставаться запущенным. Интеграции Spotify Free и длинных списков Apple Music требуют Google Chrome. Папку расширения можно показать через системное меню «Поток».
