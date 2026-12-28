# Potok · демо SwiftUI

Локально на Mac с Apple Silicon и Xcode из каталога `native/` выполните `swift test --arch arm64`, затем `swift run --arch arm64 Potok`. Для экрана нужны macOS 13 или новее. Аккаунты и Node.js не требуются.

Когда файл workflow появится в основной ветке, откройте **Actions → Native macOS arm64 → Run workflow** и выберите проверяемую ветку. Запуск только ручной.

После успешной сборки и XCTest скачайте артефакт **Potok-arm64** в течение 7 дней. Распакуйте ZIP и выполните на совместимом Mac в каталоге архива следующие команды.

```sh
tar -xzf Potok-arm64.tar.gz
./Potok
```

Это отладочный исполняемый файл SwiftPM без подписи Developer ID и нотариального заверения. Workflow не создаёт релиз. Если macOS блокирует скачанный файл, соберите демо локально.
