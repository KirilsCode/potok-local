#if DEBUG || POTOK_PREVIEW
import SwiftUI

struct YouTubeGuide: View {
    let ru: Bool

    // One playlistItems.insert per missing unique ID. Reads and search are separate.
    static func estimate(unique: Int, ru: Bool) -> String {
        let units = unique * 50
        return ru ? "Для \(unique) уникальных выбранных ID — до \(units) ед. только на добавление. Точное число новых ID до сверки цели неизвестно; уже имеющиеся не добавляются. Остаток квоты неизвестен."
                  : "For \(unique) unique selected IDs — up to \(units) units for inserts only. The exact number of new IDs is unknown until the target is checked; existing tracks are skipped. Remaining quota is unknown."
    }

    static func issue(_ code: String?, ru: Bool) -> String? {
        switch code {
        case "permission":
            return ru ? "Проверьте, что YouTube Data API v3 включён в проекте клиента. При входе разрешите управление YouTube."
                      : "Enable YouTube Data API v3 in the client’s project and grant YouTube management access at sign-in."
        case "quota":
            return ru ? "Google сообщил об исчерпании квоты. Проверьте лимиты проекта и дождитесь сброса нужной квоты."
                      : "Google reported exhausted quota. Check the project limits and wait for the relevant quota to reset."
        case "rate":
            return ru ? "Слишком частые запросы. Выждите указанную Google паузу перед новым входом."
                      : "Too many requests. Wait before signing in again and respect any delay specified by Google."
        case "declined":
            return ru ? "Вход отменён или отклонён. Проверьте список тестовых пользователей и при желании начните вход заново."
                      : "Sign-in cancelled or denied. Check test users before starting sign-in again."
        case "incomplete":
            return ru ? "Вход не завершён. Проверьте JSON Desktop app и наличие канала YouTube у выбранного аккаунта."
                      : "Sign-in incomplete. Check the Desktop app JSON and that the selected account has a YouTube channel."
        default: return nil
        }
    }

    var body: some View {
        DisclosureGroup(ru ? "Как подключить YouTube и проверить квоты" : "YouTube setup and quotas") {
            VStack(alignment: .leading, spacing: 8) {
                Text(ru ? "1. В Google Cloud выберите проект и включите YouTube Data API v3 в библиотеке API."
                        : "1. Select a Google Cloud project and enable YouTube Data API v3 in the API Library.")
                Text(ru ? "2. В Google Auth Platform настройте Branding и Audience. Для External в режиме Testing добавьте свой адрес в Test users. В Data Access проверьте разрешение youtube.force-ssl на управление данными YouTube."
                        : "2. Set up Branding and Audience in Google Auth Platform. For External in Testing, add your email under Test users. In Data Access, review the youtube.force-ssl permission to manage YouTube data.")
                Text(ru ? "3. Clients → Create client → Desktop app → Create → Download JSON. Не публикуйте файл и не отправляйте его другим."
                        : "3. Clients → Create client → Desktop app → Create → Download JSON. Keep the file private and never upload it publicly.")
                Text(ru ? "4. Запустите движок, выберите JSON и войдите в браузере под аккаунтом нужного канала. Вернитесь и нажмите ⌘R. При отмене начните вход заново."
                        : "4. Start the engine, choose the JSON and sign in via browser with the channel’s account. Return and press ⌘R. If cancelled, start sign-in again.")
                Text(ru ? "Клиент загружается до остановки движка. Данные входа сохраняются в локальном профиле Preview."
                        : "Client configuration lasts until the engine stops. Sign-in data is stored in the local Preview profile.")
                Text(ru ? "Большие плейлисты могут занять несколько дней" : "Large playlists may take several days").bold()
                Text(ru ? "По умолчанию search.list имеет отдельный лимит 100 вызовов в день. Для чтения и добавления действует общая квота проекта 10 000 ед. в день. Страница playlistItems.list стоит 1 ед., playlistItems.insert — 50 ед. Лимиты проекта могут отличаться."
                        : "By default search.list has a separate limit of 100 calls per day. Reads and playlist additions share a project budget of 10,000 units per day. Each playlistItems.list page costs 1 unit and each playlistItems.insert costs 50. Project limits may differ.")
                Text(ru ? "Пример для 632 уникальных треков" : "Example for 632 unique tracks")
                Text(Self.estimate(unique: 632, ru: ru))
                Link(ru ? "Инструкция Google OAuth" : "Google OAuth instructions",
                     destination: URL(string: "https://developers.google.com/identity/protocols/oauth2/native-app")!)
                Link(ru ? "Стоимость запросов YouTube" : "YouTube quota costs",
                     destination: URL(string: "https://developers.google.com/youtube/data/determine_quota_cost")!)
                Link(ru ? "Квоты проекта в Google Cloud" : "Project quotas in Google Cloud",
                     destination: URL(string: "https://console.cloud.google.com/iam-admin/quotas")!)
            }.font(.callout).fixedSize(horizontal: false, vertical: true).padding(.top, 6)
        }
    }
}
#endif
