#if DEBUG || POTOK_PREVIEW
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class AccountPanel: ObservableObject {
    typealias Service = AccountConnection.Service
    enum Action { case refresh, connect(Service), disconnect(Service), configure(String, replacing: Bool) }
    enum Notice { case browser, denied, unavailable, failed, saved, conflict, invalidGoogle, googleReady, resetDone, resetBusy, resetFailed }
    @Published private(set) var status: AccountConnection.Status?
    @Published private(set) var notice: Notice?
    @Published private(set) var busy = false
    private var owner: AccountProcess?
    private(set) var api: AccountConnection?

    init(api: AccountConnection? = nil) { self.api = api }

    func account(_ service: Service) -> AccountConnection.Status.Account? {
        service == .spotify ? status?.accounts.spotify : status?.accounts.youtube
    }

    func canConnect(_ service: Service) -> Bool {
        guard let status, account(service) == nil else { return false }
        return service == .spotify ? status.configured.spotify : status.configured.youtube
    }

    func playlists(_ service: Service) async throws -> [AccountConnection.Playlist] {
        guard !busy, let api, account(service) != nil else { throw AccountConnection.Failure.http(401) }
        return try await api.playlists(service)
    }

    func tracks(_ service: Service, playlist: AccountConnection.Playlist) async throws -> [AccountConnection.Track] {
        guard !busy, let api, account(service) != nil else { throw AccountConnection.Failure.http(401) }
        return try await api.tracks(service, playlist: playlist)
    }

    func perform(_ action: Action) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        notice = nil
        do {
            if api == nil {
                guard case .refresh = action else { return }
                let process = AccountProcess(port: 4317)
                owner = process
                api = try await process.start()
            }
            guard let api else { return }
            switch action {
            case .refresh: break
            case .connect(let service):
                guard canConnect(service) else { return }
                try await api.beginAuthorization(service)
                notice = .browser
                return
            case .configure(let value, let replacing):
                guard let status, status.accounts.spotify == nil, status.configured.spotify == replacing,
                      AccountConnection.validClientID(value) else { notice = .conflict; return }
                try await api.configureSpotify(value, replacing: replacing)
            case .disconnect(let service):
                guard account(service) != nil else { return }
                try await api.disconnect(service)
            }
            status = try await api.status()
            if case .configure = action { notice = .saved }
        } catch {
            status = nil
            if error is AccountProcess.Failure {
                notice = .unavailable
            } else {
                switch error as? AccountConnection.Failure {
                case .forbidden, .http(401): notice = .denied
                case .busy: notice = .conflict
                case .offline: notice = .unavailable
                default: notice = .failed
                }
            }
            await stop()
        }
    }

    func configureGoogle(_ url: URL) async {
        guard !busy, let owner, let api, account(.youtube) == nil else { return }
        busy = true
        defer { busy = false }
        do {
            try await owner.configureGoogle(url)
            status = try await api.status()
            notice = .googleReady
        } catch AccountProcess.Failure.busy { notice = .conflict }
        catch AccountProcess.Failure.unavailable { notice = .unavailable }
        catch { notice = .invalidGoogle }
    }

    func chrome(_ action: AccountProcess.ChromeAction) async throws -> AccountProcess.ChromeLink {
        guard !busy, let owner else { throw AccountProcess.Failure.unavailable }
        busy = true
        defer { busy = false }
        return try await owner.chrome(action)
    }

    func importCSV(_ file: URL, expected: Int?) async throws -> [AccountProcess.CSVRow] {
        guard !busy else { throw AccountProcess.Failure.busy }
        if owner == nil { await perform(.refresh) }
        guard let owner else { throw AccountProcess.Failure.unavailable }
        busy = true
        defer { busy = false }
        return try await owner.importCSV(file, expected: expected)
    }

    func history() async throws -> AccountProcess.History {
        guard !busy, let owner else { throw AccountProcess.Failure.busy }
        return try await owner.history()
    }

    func resetProfile() async {
        guard !busy, let owner else { return }
        busy = true
        defer { busy = false }
        do {
            try await owner.resetProfile(confirmed: true)
            notice = .resetDone
        } catch AccountProcess.Failure.busy {
            notice = .resetBusy
            return
        } catch { notice = .resetFailed }
        await stop()
    }

    func stop() async {
        let process = owner
        owner = nil
        api = nil
        status = nil
        try? await process?.stop()
    }
}

struct AccountScreen: View {
    @StateObject private var panel = AccountPanel()
    @Environment(\.locale) private var locale
    @State private var chrome = false
    @State private var csv = false
    @State private var preview = false
    @State private var verify = false
    @State private var history = false
    @State private var confirmingReset = false
    @State private var pending: AccountConnection.Service?
    private var ru: Bool { locale.language.languageCode?.identifier == "ru" }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(ru ? "Источники" : "Sources").font(.headline)
                Spacer()
                if panel.busy { ProgressView().controlSize(.small) }
                #if POTOK_PREVIEW
                if panel.status != nil {
                    Button(ru ? "Сбросить Preview…" : "Reset Preview…", role: .destructive) { confirmingReset = true }
                        .alert(ru ? "Сбросить Potok Preview?" : "Reset Potok Preview?", isPresented: $confirmingReset) {
                            Button(ru ? "Удалить данные" : "Delete data", role: .destructive) {
                                Task { await panel.resetProfile() }
                            }
                            Button(ru ? "Отмена" : "Cancel", role: .cancel) {}
                        } message: {
                            Text(ru ? "Движок остановится. Удалятся локальные входы, настройки, кеш, привязка расширения, черновики и история Preview. Плейлисты, Chrome, Electron и экспортированные файлы сохранятся."
                                    : "The engine will stop. Local sign-ins, settings, cache, extension pairing, drafts and Preview history will be deleted. Playlists, Chrome, Electron and exported files stay intact.")
                        }
                    Button(ru ? "Остановить" : "Stop engine") { Task { await panel.stop() } }
                } else {
                    Button(ru ? "Запустить" : "Start engine") { Task { await panel.perform(.refresh) } }
                }
                #endif
                Button(ru ? "Обновить" : "Refresh") { Task { await panel.perform(.refresh) } }
                    .keyboardShortcut("r")
                    .disabled(panel.status == nil && Bundle.main.bundleIdentifier == "app.potok.native.preview")
            }
            Button(ru ? "Импорт CSV без входа…" : "Import CSV without signing in…") { csv = true }
                .sheet(isPresented: $csv) { CSVImport(panel: panel, ru: ru) }
            if panel.status != nil {
                Button(ru ? "Расширение Chrome…" : "Chrome extension…") { chrome = true }
                    .sheet(isPresented: $chrome) { ChromePairing(panel: panel, ru: ru) }
                row(.spotify, "Spotify · OAuth")
                SpotifyConfig(panel: panel, ru: ru)
                row(.youtube, "YouTube")
                if panel.account(.youtube) == nil { googleSetup }
                if let api = panel.api, panel.account(.youtube) != nil {
                    if panel.account(.spotify) != nil {
                        Button(ru ? "Предпросмотр…" : "Preview…") { preview = true }
                            .sheet(isPresented: $preview) { AccountPreview(api: api, ru: ru) }
                    }
                    HStack {
                        Button(ru ? "История…" : "History…") { history = true }
                            .sheet(isPresented: $history) { AccountHistory(panel: panel, api: api, ru: ru) }
                        Button(ru ? "Сверить по ID…" : "Verify by ID…") { verify = true }
                            .sheet(isPresented: $verify) { AccountVerification(api: api, ru: ru) }
                    }
                }
            }
            #if POTOK_PREVIEW
            if panel.status == nil {
                Text(ru ? "Отдельный профиль Preview. Владельцу приложения Spotify Personal нужен Premium."
                        : "Separate Preview profile. The Spotify Personal app owner needs Premium.")
            }
            #endif
            switch panel.notice {
            case .resetDone: Text(ru ? "Профиль очищен. Нажмите «Запустить»." : "Profile cleared. Choose Start engine.")
            case .resetBusy: Text(ru ? "Сброс недоступен до завершения операции." : "Finish the active operation before resetting.")
            case .resetFailed: Text(ru ? "Не удалось подтвердить очистку профиля." : "Could not confirm profile cleanup.")
            case .invalidGoogle: Text(ru ? "Нужен JSON клиента Google типа Desktop app." : "Select a Google Desktop app client JSON file.")
            case .googleReady: Text(ru ? "Клиент загружен до остановки движка. Нажмите «Войти в браузере»."
                                       : "Client loaded until the engine stops. Choose Sign in via browser.")
            case .browser: Text(ru ? "Завершите вход в браузере и обновите статус." : "Finish in your browser, then refresh.")
            case .denied: Text(ru ? "Доступ запрещён." : "Access denied.")
            case .unavailable: Text(ru ? "Движок недоступен. Проверьте Node, профиль и порт 4317." : "Engine unavailable. Check Node, the profile and port 4317.")
            case .saved: Text(ru ? "Client ID сохранён." : "Client ID saved.")
            case .conflict: Text(ru ? "Обновите статус и проверьте подключение." : "Refresh status and check the connection.")
            case .failed: Text(ru ? "Операция не выполнена. Обновите статус." : "Operation failed. Refresh status.")
            case nil: EmptyView()
            }
            Spacer()
        }
        .padding().frame(minWidth: 530, minHeight: 410)
        .disabled(panel.busy)
        #if !POTOK_PREVIEW
        .task { await panel.perform(.refresh) }
        #endif
        .onDisappear { Task { await panel.stop() } }
        .alert(ru ? "Отключить аккаунт?" : "Disconnect account?",
               isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
               presenting: pending) { service in
            Button(ru ? "Отключить" : "Disconnect", role: .destructive) {
                Task { await panel.perform(.disconnect(service)) }
            }
            Button(ru ? "Отмена" : "Cancel", role: .cancel) {}
        } message: { service in
            let name = service == .spotify ? "Spotify" : "YouTube"
            Text(ru ? "Удалятся локальный доступ к \(name), все рабочие связки и черновики этого профиля. Плейлисты сохранятся."
                    : "Remove local \(name) access and all non-demo pairs and drafts in this profile. Playlists will remain.")
        }
    }

    private var googleSetup: some View {
        VStack(alignment: .leading) {
            Button(ru ? "Выбрать JSON Google Desktop…" : "Choose Google Desktop JSON…") {
                let picker = NSOpenPanel()
                picker.allowedContentTypes = [.json]
                guard picker.runModal() == .OK, let file = picker.url else { return }
                Task { await panel.configureGoogle(file) }
            }
            Group {
                switch panel.status?.googleIssue {
                case "permission": Text(ru ? "Проверьте разрешения и доступ к YouTube Data API v3."
                                           : "Check permissions and YouTube Data API v3 access.")
                case "quota": Text(ru ? "Достигнут лимит запросов YouTube." : "YouTube request limit reached.")
                case "declined": Text(ru ? "Google не предоставил доступ." : "Google did not grant access.")
                case "incomplete": Text(ru ? "Вход не завершён. Проверьте клиент и канал YouTube."
                                           : "Sign-in incomplete. Check your client and YouTube channel.")
                default: Text(ru ? "Включите YouTube Data API v3 и настройте согласие в Google Cloud. Действуют квоты."
                                 : "Enable YouTube Data API v3 and set up consent in Google Cloud. Quotas apply.")
                }
            }.font(.caption)
        }
    }

    private func row(_ service: AccountConnection.Service, _ name: String) -> some View {
        GroupBox {
            HStack {
                VStack(alignment: .leading) {
                    Text(name).bold()
                    if let account = panel.account(service) {
                        Text((ru ? "Подключён · " : "Connected · ") + account.name)
                    } else if panel.canConnect(service) {
                        Text(ru ? "Не подключён" : "Disconnected")
                    } else {
                        Text(ru ? "OAuth не настроен."
                                : "OAuth is not configured.")
                    }
                }
                Spacer()
                if panel.account(service) != nil {
                    PlaylistButton(panel: panel, service: service, name: name, ru: ru)
                    Button(ru ? "Отключить…" : "Disconnect…") { pending = service }
                } else {
                    Button(ru ? "Войти в браузере…" : "Sign in via browser…") {
                        Task { await panel.perform(.connect(service)) }
                    }.disabled(!panel.canConnect(service))
                }
            }.padding(6)
        }
    }
}

private struct SpotifyConfig: View {
    @ObservedObject var panel: AccountPanel
    let ru: Bool
    @State private var value = ""
    @State private var confirming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(ru ? "Владельцу приложения Spotify Personal нужен Premium. Сам Client ID доступа не даёт."
                    : "The Spotify Personal app owner needs Premium. A Client ID alone does not grant access.")
            if panel.account(.spotify) != nil {
                Text(ru ? "Для замены Client ID сначала отключите Spotify."
                        : "Disconnect Spotify before replacing the Client ID.")
            } else {
                let replacing = panel.status?.configured.spotify == true
                HStack {
                    SecureField("Spotify Client ID", text: $value)
                    Button(ru ? "Отмена" : "Cancel") { value = "" }.disabled(value.isEmpty)
                    Button(replacing ? (ru ? "Заменить…" : "Replace…") : (ru ? "Сохранить" : "Save")) {
                        if replacing { confirming = true } else { save(false) }
                    }.disabled(!AccountConnection.validClientID(value))
                }
                if !value.isEmpty && !AccountConnection.validClientID(value) {
                    Text(ru ? "Нужно 32 латинские буквы или цифры." : "Enter 32 ASCII letters or digits.")
                }
            }
        }
        .alert(ru ? "Заменить Client ID Spotify?" : "Replace Spotify Client ID?", isPresented: $confirming) {
            Button(ru ? "Заменить" : "Replace", role: .destructive) { save(true) }
            Button(ru ? "Отмена" : "Cancel", role: .cancel) { value = "" }
        } message: {
            Text(ru ? "Прежние запросы входа станут недействительны." : "Pending sign-in requests will expire.")
        }
    }

    private func save(_ replacing: Bool) {
        let input = value
        value = ""
        Task { await panel.perform(.configure(input, replacing: replacing)) }
    }
}

@MainActor
struct ChromeIDEntry: View {
    let ru: Bool
    @Binding var value: String
    let start: (String) -> Void

    func paste(from board: NSPasteboard) {
        value = AccountProcess.chromeID(board.string(forType: .string) ?? "") ?? ""
    }

    var body: some View {
        let id = AccountProcess.chromeID(value)
        HStack {
            TextField(ru ? "ID расширения" : "Extension ID", text: $value)
                .textFieldStyle(.roundedBorder)
                .onSubmit { if let id { start(id) } }
            Button(ru ? "Вставить ID" : "Paste ID") { paste(from: .general) }
        }
        if id == nil {
            Text(ru ? "Нужны 32 строчные латинские буквы от a до p без пробелов внутри."
                    : "Enter 32 lowercase letters a–p with no spaces inside.")
                .font(.caption)
        }
        if id != nil {
            Text(ru ? "2. Сверьте ID с расширением и подтвердите получение кода."
                    : "2. Check the ID against the extension and confirm to get a code.")
        }
        Button(ru ? "Получить код на 2 минуты" : "Get a two-minute code") {
            if let id { start(id) }
        }.disabled(id == nil)
    }
}

private struct ChromePairing: View {
    @ObservedObject var panel: AccountPanel
    let ru: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var extensionID = ""
    @State private var link: AccountProcess.ChromeLink?
    @State private var failed = false

    private func imported(_ list: AccountProcess.ChromePlaylist, youtube: Bool = false) -> some View {
        let canAppend = (!youtube || list.indexed == true) && list.partial && (1...10000).contains(list.total) && list.tracks.count < list.total
        let total = list.total > 0 ? String(list.total) : "?"
        return VStack(alignment: .leading) {
            Text(list.name.isEmpty ? list.id : list.name).font(.headline).lineLimit(1)
            HStack {
                Text("\(list.tracks.count) / \(total)").monospacedDigit()
                if canAppend {
                    Button(ru ? "Добавить видимые строки…" : "Add visible rows…") {
                        Task { await update(.appendRows) }
                    }
                }
            }
            if !youtube, let id = list.importId, let api = panel.api {
                ImportTarget(api: api, status: panel.status, ru: ru, source: "chrome", id: id, partial: list.partial)
            }
            if youtube {
                ManualSpotifyButton(ru: ru, items: list.tracks.map {
                    .init(id: $0.position, title: $0.title, artist: $0.artist, spotifyID: nil, youtubeID: $0.id, unavailable: $0.unavailable)
                })
                if canAppend {
                    Text(ru ? "Неполный список. Прокрутите этот же плейлист без смены порядка и добавьте строки. Только сверка."
                            : "Partial list. Scroll the same playlist without reordering and add rows. Review only.")
                } else if list.partial {
                    Text(ru ? "Полнота не подтверждена. Для полного списка используйте CSV. Запись отключена."
                            : "Coverage unverified. Use CSV for the full list. Writing disabled.")
                } else {
                    Text(ru ? "Все позиции YouTube Music собраны. Только сверка." : "All YouTube Music positions collected. Review only.")
                }
            } else if canAppend {
                Text(ru ? "Для записи нужны все позиции. Прокрутите тот же плейлист без смены сортировки и добавьте строки."
                        : "All positions required. Scroll the same playlist without changing sort order and add rows.")
            } else if list.partial {
                Text(ru ? "Полнота не подтверждена. Запись заблокирована. Используйте CSV."
                        : "Coverage unverified. Writing blocked. Use CSV.")
            }
            List(list.tracks, id: \.position) { track in
                VStack(alignment: .leading) {
                    Text("\(track.position). \(track.title) — \(track.artist)")
                    HStack {
                        Text(track.id ?? "—").textSelection(.enabled)
                        if track.duration > 0 {
                            Text(String(format: "%d:%02d", track.duration / 60000, track.duration / 1000 % 60))
                        }
                        if track.unavailable { Text(ru ? "Недоступно" : "Unavailable") }
                    }.font(.caption).foregroundStyle(.secondary)
                }
            }.frame(height: 140)
        }
    }

    private func comparison(_ data: AccountProcess.Comparison) -> some View {
        VStack(alignment: .leading) {
            Text("\(data.source) (\(data.rows.count)) → Spotify · \(data.name)").lineLimit(1)
            Text("\(data.targetId) · \(data.count) / \(data.total > 0 ? String(data.total) : "?")")
                .font(.caption).textSelection(.enabled)
            Text(ru ? "Сверка только по снимку. Владение не проверено, запись отключена."
                    : "Snapshot only. Ownership unverified, writing disabled.")
            if data.sourcePartial || data.partial {
                Text(ru ? "Неполные данные" : "Incomplete coverage").bold()
            }
            ManualSpotifyButton(ru: ru, items: data.rows.map {
                .init(id: $0.row, title: $0.title, artist: $0.artist, spotifyID: $0.spotifyID,
                      youtubeID: $0.youtubeID, unavailable: $0.status == "unavailable",
                      candidateID: $0.candidate?.id, present: $0.status == "present")
            }, targetID: data.targetId)
            List(data.rows, id: \.row) { row in
                VStack(alignment: .leading) {
                    Text("\(row.position). \(row.title) — \(row.artist)")
                    if let track = row.candidate {
                        let label = row.status == "present" ? (ru ? "ID уже есть" : "ID present") : (ru ? "Кандидат" : "Candidate")
                        Text("\(label) · #\(track.position) \(track.title) — \(track.artist) · \(track.id ?? "")")
                            .font(.caption).textSelection(.enabled)
                    } else if row.status == "unavailable" {
                        Text(ru ? "Недоступно" : "Unavailable")
                    } else {
                        Text(ru ? "В снимке не найдено" : "Not found in snapshot")
                    }
                }
            }.frame(height: 160)
        }
    }

    private func update(_ action: AccountProcess.ChromeAction) async {
        do { link = try await panel.chrome(action); failed = false }
        catch { failed = true; link = nil }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ru ? "Расширение Chrome · Preview" : "Chrome extension · Preview").font(.headline)
            Text(ru ? "Связь с расширением не подтверждает аккаунт Spotify. Источник только для чтения."
                    : "Extension pairing does not verify a Spotify account. Read-only source.")
            if panel.busy {
                ProgressView(ru ? "Ожидание движка…" : "Waiting for engine…").controlSize(.small)
            }
            if failed {
                Text(ru ? "Не удалось проверить связь." : "Unable to check link.")
            } else if let id = link?.linked {
                Text((ru ? "Связано: " : "Linked: ") + id)
                if link?.playlist == nil && link?.youtube == nil && link?.comparison == nil {
                    Button(ru ? "Импорт из активной вкладки Spotify…" : "Import from active Spotify tab…") {
                        Task { await update(.importRows) }
                    }
                    Button(ru ? "Видимые строки YouTube Music…" : "Visible YouTube Music rows…") {
                        Task { await update(.youtubeRows) }
                    }
                }
                if link?.playlist == nil, let source = link?.youtube?.importId ?? link?.csvId {
                    let name = link?.youtube == nil ? "CSV (\(link?.csvCount ?? 0))" : "YouTube Music"
                    Button(ru ? "\(name) → Сверить с открытой целью Spotify…" : "\(name) → Compare with open Spotify target…") {
                        Task { await update(.target(source)) }
                    }
                }
                if link?.issue == "stale" {
                    Text(ru ? "Источник изменился. Обновите данные." : "Source changed. Refresh the snapshot.")
                } else if link?.issue == "conflict" {
                    Text(ru ? "Плейлист или позиции изменились. Строки не добавлены."
                            : "Playlist or positions changed. No rows added.")
                } else if link?.issue == "timeout" {
                    Text(ru ? "Код истёк. Повторите импорт или выберите CSV." : "Code expired. Retry or choose CSV.")
                } else if link?.issue != nil {
                    Text(ru ? "Строки недоступны. Закройте окно и выберите импорт CSV."
                            : "No readable rows. Close this window and choose CSV import.")
                }
                if let data = link?.comparison { comparison(data) }
                else if let youtube = link?.youtube { imported(youtube, youtube: true) }
                if let playlist = link?.playlist { imported(playlist) }
            } else if let code = link?.code, let until = link?.until {
                if link?.target == true {
                    Text(ru ? "Откройте свой целевой плейлист Spotify. Передайте отображённые строки через расширение для сверки."
                            : "Open your destination Spotify playlist. Send displayed rows through the extension for comparison.")
                } else if code.hasPrefix("ytm:") {
                    Text(ru ? "Откройте плейлист YouTube Music. Вставьте код в расширение и нажмите «Передать открытый плейлист YouTube Music». До 500 отображённых строк."
                            : "Open a YouTube Music playlist. Paste the code in the extension and click “Send open YouTube Music playlist to Potok”. Up to 500 rendered rows.")
                } else if code.hasPrefix("snapshot:") {
                    Text(ru ? "Откройте плейлист Spotify. Вставьте код и нажмите «Передать отображённые строки Spotify в Preview». Доступны только строки, загруженные на странице."
                            : "Open a Spotify playlist, paste the code and click “Send displayed Spotify rows to Preview”. Only rendered rows are included.")
                } else {
                    Text(ru ? "3. Скопируйте код, вставьте в расширение Потока и нажмите «Связать Preview»."
                            : "3. Copy the code, paste it in the Potok extension and click Link Preview.")
                    Button(ru ? "Скопировать код" : "Copy code") {
                        guard Date().timeIntervalSince1970 * 1000 < until else { return }
                        let board = NSPasteboard.general
                        board.clearContents()
                        board.setString(code, forType: .string)
                    }
                }
                Text(code).font(.body.monospaced()).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                Text(Date(timeIntervalSince1970: until / 1000), style: .timer)
            } else if link != nil {
                Text(ru ? "1. Откройте расширение Потока в Chrome и нажмите «Preview · Скопировать ID»."
                        : "1. Open the Potok extension in Chrome and click Preview · Copy ID.")
                ChromeIDEntry(ru: ru, value: $extensionID) { id in
                    Task { await update(.start(id)) }
                }
            }
            HStack {
                if link?.comparison != nil || link?.playlist != nil || link?.youtube != nil || link?.code?.hasPrefix("preview:") == false {
                    Button(ru ? "Сбросить импорт" : "Clear import") { Task { await update(.cancelImport) } }
                }
                if link?.linked != nil || link?.code != nil {
                    Button(ru ? "Отключить" : "Disconnect") { Task { await update(.disconnect) } }
                }
                Button(ru ? "Проверить" : "Check") { Task { await update(.status) } }
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
            }
        }
        .padding().frame(width: 470).disabled(panel.busy)
        .task { await update(.status) }
        .task(id: link?.code) {
            while link?.code != nil {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                if !panel.busy { await update(.status) }
            }
        }
    }
}

private struct ImportTarget: View {
    let api: AccountConnection
    let status: AccountConnection.Status?
    let ru: Bool
    let source, id: String
    let partial: Bool
    @State private var selected: AccountConnection.LocalSource?

    var body: some View {
        if status?.configured.youtube == false && status?.accounts.youtube == nil {
            Text(ru ? "Цель YouTube недоступна. Google OAuth не настроен."
                    : "YouTube target unavailable. Google OAuth is not configured.").font(.caption)
        }
        Menu(ru ? "Сопоставить…" : "Match tracks…") {
            Button("→ YouTube") { selected = .init(kind: source, id: id, dest: .youtube, partial: partial) }
                .disabled(status?.accounts.youtube == nil)
            if source == "csv" {
                Button("→ Spotify (Personal)") { selected = .init(kind: source, id: id, dest: .spotify, partial: partial) }
                    .disabled(status?.accounts.spotify == nil)
            }
        }
        .sheet(item: $selected) { input in AccountPreview(api: api, ru: ru, imported: input) }
    }
}

private struct CSVImport: View {
    @ObservedObject var panel: AccountPanel
    let ru: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var count = ""
    @State private var rows: [AccountProcess.CSVRow] = []
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading) {
            Text(ru ? "Локальная проверка CSV · UTF-8 до 256 КиБ" : "Local CSV review · UTF-8 up to 256 KiB")
            HStack {
                TextField(ru ? "Всего в источнике" : "Source track count", text: $count)
                    .frame(width: 155).onChange(of: count) { _ in rows = [] }
                Button(ru ? "Выбрать файл…" : "Choose file…") {
                    let picker = NSOpenPanel()
                    picker.allowedContentTypes = [.commaSeparatedText]
                    guard picker.runModal() == .OK, let file = picker.url else { return }
                    failed = false
                    rows = []
                    Task {
                        do { rows = try await panel.importCSV(file, expected: Int(count)) }
                        catch { failed = true }
                    }
                }
                .disabled(!count.isEmpty && !(1...10000).contains(Int(count) ?? 0))
                if panel.busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            if failed {
                Text(ru ? "Проверьте файл, заголовки CSV и запуск движка." : "Check the file, CSV headers and engine startup.")
            }
            HStack {
                Text(ru ? "Позиций: \(rows.count)" : "Rows: \(rows.count)")
                if !rows.isEmpty {
                    ManualSpotifyButton(ru: ru, items: rows.map {
                        .init(id: $0.row - 1, title: $0.title, artist: $0.artist, spotifyID: $0.ids["spotify"],
                              youtubeID: $0.ids["youtube"], unavailable: $0.unavailable)
                    })
                }
            }
            if let id = rows.first?.importId, let api = panel.api {
                let partial = rows.first?.partial != false
                if partial {
                    Text(ru ? "Только просмотр. Укажите размер источника и проверьте позиции 1…N и данные строк."
                            : "Review only. Enter the source count and check positions 1…N and row data.")
                }
                ImportTarget(api: api, status: panel.status, ru: ru, source: "csv", id: id, partial: partial)
            }
            List(rows) { track in
                HStack {
                    Text(String(track.position)).monospacedDigit()
                    Text(track.title.isEmpty ? track.ids.values.sorted().joined(separator: " · ") : track.title)
                    Text(track.artist).foregroundStyle(.secondary)
                    if track.unavailable { Text(ru ? "Недоступно" : "Unavailable") }
                }
            }
        }
        .padding().frame(width: 520, height: 360).disabled(panel.busy)
    }
}
#endif
