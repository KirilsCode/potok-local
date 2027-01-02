#if DEBUG || POTOK_PREVIEW
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class AccountPanel: ObservableObject {
    typealias Service = AccountConnection.Service
    enum Action { case refresh, connect(Service), disconnect(Service), configure(String, replacing: Bool) }
    enum Notice { case browser, denied, unavailable, failed, saved, conflict, invalidGoogle, googleReady, resetDone, resetBusy, resetFailed }
    @Published var showingCSV = false
    @Published private(set) var status: AccountConnection.Status? {
        didSet { statusGeneration += 1 }
    }
    @Published private(set) var statusGeneration = 0
    @Published private(set) var notice: Notice?
    @Published private(set) var busy = false
    private var owner: AccountProcess?
    private(set) var api: AccountConnection?

    init(api: AccountConnection? = nil, owner: AccountProcess? = nil) { self.api = api; self.owner = owner }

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

    func importMetadata(_ read: (AccountProcess) async throws -> [AccountProcess.CSVRow]) async throws -> [AccountProcess.CSVRow] {
        guard !busy else { throw AccountProcess.Failure.busy }
        if owner == nil { await perform(.refresh) }
        guard let owner else { throw AccountProcess.Failure.unavailable }
        busy = true
        defer { busy = false }
        return try await read(owner)
    }

    func exportCSV(importId: String, partial: Bool) async throws -> Data {
        guard !busy, let owner else { throw AccountProcess.Failure.unavailable }
        busy = true
        defer { busy = false }
        return try await owner.exportCSV(importId: importId, partial: partial)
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
    @StateObject var panel = AccountPanel()
    @Environment(\.locale) private var locale
    @State private var chrome = false
    @State private var apple = false
    @State private var preview = false
    @State private var verify = false
    @State private var confirmingReset = false
    @State private var pending: AccountConnection.Service?
    private var ru: Bool { locale.language.languageCode?.identifier == "ru" }

    private enum Page { case transfer, history, accounts }
    @State private var page: Page? = .transfer
    @State private var reverse = false

    var body: some View {
        NavigationSplitView {
            List(selection: $page) {
                Label(ru ? "Перенос" : "Transfer", systemImage: "arrow.left.arrow.right").tag(Page.transfer)
                Label(ru ? "История" : "History", systemImage: "clock").tag(Page.history)
                Label(ru ? "Аккаунты" : "Accounts", systemImage: "person.crop.circle").tag(Page.accounts)
            }
            .listStyle(.sidebar)
            .navigationSplitViewColumnWidth(min: 150, ideal: 180, max: 230)
        } detail: {
            VStack(alignment: .leading, spacing: 12) {
                notice
                if page == .history, let api = panel.api, panel.account(.youtube) != nil {
                    Button(ru ? "Сверить по ID…" : "Verify by ID…") { verify = true }
                        .sheet(isPresented: $verify) { AccountVerification(api: api, ru: ru) }
                    AccountHistory(panel: panel, api: api, ru: ru)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            switch page ?? .transfer {
                            case .transfer: transfer
                            case .accounts: accounts
                            case .history:
                                Text(ru ? "Для отчётов и сверки подключите тот же аккаунт YouTube."
                                        : "Connect the same YouTube account to view reports and verify transfers.")
                                Button(ru ? "Аккаунты" : "Accounts") { page = .accounts }
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(4)
                    }
                }
            }
            .padding().frame(minWidth: 520, minHeight: 410)
            .disabled(panel.busy)
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    if panel.busy { ProgressView().controlSize(.small) }
                    if panel.status == nil {
                        Button(ru ? "Запустить движок" : "Start engine") { Task { await panel.perform(.refresh) } }
                            .disabled(panel.busy)
                    } else {
                        Button(ru ? "Остановить движок" : "Stop engine") { Task { await panel.stop() } }
                            .disabled(panel.busy)
                        Button { Task { await panel.perform(.refresh) } } label: {
                            Label(ru ? "Обновить" : "Refresh", systemImage: "arrow.clockwise")
                        }.keyboardShortcut("r").disabled(panel.busy)
                    }
                }
            }
        }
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

    private var transfer: some View {
        let ready = panel.account(.spotify) != nil && panel.account(.youtube) != nil
        return VStack(alignment: .leading, spacing: 16) {
            Text(ru ? "Новый перенос" : "New transfer").font(.title2.bold())
            Picker(ru ? "Направление" : "Direction", selection: $reverse) {
                Text("Spotify → YouTube").tag(false)
                Text("YouTube Music → Spotify").tag(true)
            }.pickerStyle(.segmented).labelsHidden()
            if reverse {
                Text(ru ? "Spotify Free · Сверка и ручное добавление в Spotify."
                        : "Spotify Free · Compare tracks and add them manually in Spotify.")
            } else {
                Text(panel.account(.youtube) == nil
                     ? (ru ? "Для сопоставления и переноса подключите YouTube в разделе «Аккаунты»."
                           : "Connect YouTube in Accounts to match and transfer tracks.")
                     : (ru ? "YouTube подключён. После сверки подтвердите запись." : "YouTube connected. Confirm writing after review."))
            }
            TransferHelp(reverse: reverse, ru: ru)
            GroupBox {
                VStack(alignment: .leading, spacing: 14) {
                    HStack {
                        Label(ru ? "Файл CSV" : "CSV file", systemImage: "doc.text")
                        Spacer()
                        Button(ru ? "Импорт без входа…" : "Import without sign-in…") { panel.showingCSV = true }
                            .accessibilityIdentifier("transfer.csv")
                            .keyboardShortcut("o")
                            .sheet(isPresented: $panel.showingCSV) { CSVImport(panel: panel, reverse: reverse, ru: ru) }
                    }
                    Divider()
                    HStack {
                        Label("Apple Music", systemImage: "music.note.list")
                        Spacer()
                        Button(ru ? "Публичная ссылка или CSV…" : "Public link or CSV…") { apple = true }
                            .sheet(isPresented: $apple) { CSVImport(panel: panel, reverse: reverse, ru: ru, apple: true) }
                    }
                    Divider()
                    HStack {
                        Label("Chrome · " + (reverse ? "YouTube Music" : "Spotify"), systemImage: "globe")
                        Spacer()
                        Button(ru ? "Привязка и импорт…" : "Extension setup and import…") {
                            Task {
                                if panel.status == nil { await panel.perform(.refresh) }
                                chrome = panel.status != nil
                            }
                        }
                        .keyboardShortcut("o", modifiers: [.command, .shift]).accessibilityIdentifier("pairing.chrome").smokeTarget("chrome")
                        .sheet(isPresented: $chrome) { ChromePairing(panel: panel, reverse: reverse, ru: ru) }
                    }
                    Text(ru ? "Нужны привязка расширения и открытая вкладка плейлиста."
                            : "Pair the extension and open the playlist in a tab.").font(.callout).foregroundStyle(.secondary)
                    Divider()
                    HStack {
                        Label(ru ? "Официальные аккаунты" : "Official accounts", systemImage: "person.2")
                        Spacer()
                        if ready, let api = panel.api {
                            Button(ru ? "Выбрать плейлисты…" : "Select playlists…") { preview = true }
                                .sheet(isPresented: $preview) { AccountPreview(api: api, ru: ru, reverse: reverse) }
                        } else {
                            Button(ru ? "Настроить…" : "Set up…") { page = .accounts }
                        }
                    }
                    Text(ru ? "Spotify Personal требует Premium у владельца приложения."
                            : "Spotify Personal requires Premium for the app owner.").font(.callout).foregroundStyle(.secondary)
                }.padding(10)
            }
        }
    }

    @ViewBuilder private var accounts: some View {
        Text(ru ? "Аккаунты и профиль" : "Accounts and profile").font(.title2.bold()).smokeTarget("heading")
        YouTubeGuide(ru: ru)
        if panel.status != nil {
            row(.spotify, "Spotify · OAuth")
            SpotifyConfig(panel: panel, ru: ru)
            Divider()
            row(.youtube, "YouTube")
            if panel.account(.youtube) == nil { googleSetup }
            #if POTOK_PREVIEW
            Divider()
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
            #endif
        } else {
            Text(ru ? "Запустите движок в панели инструментов для входа и управления профилем Preview."
                    : "Start the engine in the toolbar to sign in and manage the Preview profile.")
        }
    }

    @ViewBuilder private var notice: some View {
        switch panel.notice {
        case .resetDone: Text(ru ? "Профиль очищен. Нажмите «Запустить движок»." : "Profile cleared. Choose Start engine.")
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
    }

    private var googleSetup: some View {
        VStack(alignment: .leading) {
            Button(ru ? "Выбрать JSON Google Desktop…" : "Choose Google Desktop JSON…") {
                let picker = NSOpenPanel()
                picker.allowedContentTypes = [.json]
                guard picker.runModal() == .OK, let file = picker.url else { return }
                Task { await panel.configureGoogle(file) }
            }
            if let issue = YouTubeGuide.issue(panel.status?.googleIssue, ru: ru) {
                Text(issue).font(.callout).fixedSize(horizontal: false, vertical: true)
            }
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

struct TransferHelp: View {
    let reverse: Bool
    let ru: Bool

    var helpURL: URL {
        URL(string: reverse
            ? "https://support.spotify.com/article/importing-your-playlists-to-spotify/"
            : "https://support.google.com/youtubemusic/answer/14729358")!
    }

    var body: some View {
        DisclosureGroup(ru ? "Как импортировать на телефоне" : "How to import on your phone") {
            VStack(alignment: .leading, spacing: 6) {
                if reverse {
                    Text(ru ? "Spotify → Моя медиатека → Импорт музыки. В TuneMyMusic проверьте, есть ли YouTube Music в списке источников."
                            : "Spotify → Your Library → Import your music. Check whether TuneMyMusic lists YouTube Music as a source.")
                } else {
                    Text(ru ? "YouTube Music → Профиль → Настройки → Конфиденциальность и данные → Перенос плейлистов из других приложений. Проверьте, есть ли Spotify в списке."
                            : "YouTube Music → Profile → Settings → Privacy & data → Transfer playlists from other apps. Check whether Spotify is listed.")
                }
                Text(ru ? "До подключения проверьте разрешения, цену и лимит треков у партнёра. Если импорта нет, используйте CSV в Potok."
                        : "Before connecting, check partner permissions, fees and track limits. If import is unavailable, use CSV in Potok.")
                Link(reverse ? (ru ? "Справка Spotify" : "Spotify Support")
                             : (ru ? "Справка YouTube Music" : "YouTube Music Help"), destination: helpURL)
            }.font(.callout).frame(maxWidth: .infinity, alignment: .leading)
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
        }.accessibilityIdentifier("pairing.issue").smokeTarget("issue").disabled(id == nil)
    }
}

private struct ChromePairing: View {
    @ObservedObject var panel: AccountPanel
    let reverse: Bool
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
            if let id = list.importId {
                HStack {
                    SaveCSVButton(panel: panel, ru: ru, importId: id, partial: list.partial)
                    Text(list.partial ? (ru ? "Неполный снимок" : "Partial snapshot")
                                      : (ru ? "Полный снимок" : "Complete snapshot")).font(.caption)
                }
                if youtube && list.indexed != true {
                    Text(ru ? "Позиции указаны в порядке видимых строк." : "Positions follow visible row order.").font(.caption)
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
                    if reverse {
                        Button(ru ? "Видимые строки YouTube Music…" : "Visible YouTube Music rows…") {
                            Task { await update(.youtubeRows) }
                        }
                    } else {
                        Button(ru ? "Импорт из активной вкладки Spotify…" : "Import from active Spotify tab…") {
                            Task { await update(.importRows) }
                        }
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
                Text(code).smokeTarget("issued").font(.body.monospaced()).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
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
    var reverse = false
    var compareCSV: ((AccountConnection.Preview) -> Void)? = nil
    @State private var selected: AccountConnection.LocalSource?

    var body: some View {
        if !reverse && status?.configured.youtube == false && status?.accounts.youtube == nil {
            Text(ru ? "Цель YouTube недоступна. Google OAuth не настроен."
                    : "YouTube target unavailable. Google OAuth is not configured.").font(.caption)
        }
        Menu(ru ? "Сопоставить…" : "Match tracks…") {
            if !reverse {
                Button("→ YouTube") { selected = .init(kind: source, id: id, dest: .youtube, partial: partial) }
                    .disabled(status?.accounts.youtube == nil)
            } else if source == "csv" {
                Button("→ Spotify (Personal)") { selected = .init(kind: source, id: id, dest: .spotify, partial: partial) }
                    .disabled(status?.accounts.spotify == nil)
            }
        }
        .sheet(item: $selected) { input in AccountPreview(api: api, ru: ru, imported: input, compareCSV: compareCSV) }
    }
}

private struct SaveCSVButton: View {
    @ObservedObject var panel: AccountPanel
    let ru: Bool
    let importId: String
    let partial: Bool
    @State private var saveFailed = false

    private func saveCSV() {
        let picker = NSSavePanel()
        picker.allowedContentTypes = [.commaSeparatedText]
        picker.nameFieldStringValue = partial ? "Potok-partial.csv" : "Potok.csv"
        if partial {
            picker.message = ru ? "Сохранятся только импортированные строки. Полнота не подтверждена."
                                : "Only imported rows will be saved. Completeness is unverified."
        }
        guard picker.runModal() == .OK, let url = picker.url else { return }
        Task {
            do {
                let data = try await panel.exportCSV(importId: importId, partial: partial)
                try data.write(to: url, options: .atomic)
            } catch { saveFailed = true }
        }
    }

    var body: some View {
        Button(ru ? "Сохранить CSV…" : "Save CSV…") { saveCSV() }
            .alert(ru ? "Не удалось сохранить CSV. Проверьте текущий импорт и место сохранения."
                      : "Could not save CSV. Check the current import and destination.", isPresented: $saveFailed) {
                Button("OK", role: .cancel) {}
            }
    }
}

private struct CSVImport: View {
    @ObservedObject var panel: AccountPanel
    @State var reverse = false
    let ru: Bool
    var apple = false
    @State private var link = ""
    @State private var linkFailed = false
    @Environment(\.dismiss) private var dismiss
    @State private var count = ""
    @State private var rows: [AccountProcess.CSVRow] = []
    @State private var failed = false

    @State private var baseline: AccountConnection.Preview?
    @State private var plan: AccountConnection.Delta?
    @State private var missingIDs: [Int: String]?
    @State private var exporting = false
    @State private var exportFailed = false
    @State private var comparing = false
    @State private var issue: AccountConnection.Failure?

    private func beginComparison(_ draft: AccountConnection.Preview) {
        baseline = draft
        count = ""
        rows = []
    }

    private func compare(_ draft: AccountConnection.Preview, api: AccountConnection, missingOnly: Bool = false) {
        guard !comparing else { return }
        plan = nil
        missingIDs = nil
        comparing = true
        exportFailed = false
        issue = nil
        Task {
            defer { comparing = false }
            do {
                if missingOnly { missingIDs = try await api.missingPlan(draft, rows: rows) }
                else { plan = try await api.delta(draft, rows: rows) }
            }
            catch { issue = error as? AccountConnection.Failure ?? .offline }
        }
    }

    var body: some View {
        VStack(alignment: .leading) {
            if apple {
                Picker("Apple Music →", selection: $reverse) {
                    Text("YouTube").tag(false)
                    Text("Spotify").tag(true)
                }.pickerStyle(.segmented)
                HStack {
                    TextField("https://music.apple.com/…/playlist/…", text: $link)
                        .onChange(of: link) { _ in rows = []; linkFailed = false }
                    Button(ru ? "Прочитать" : "Read playlist") {
                        failed = false
                        linkFailed = false
                        rows = []
                        Task {
                            do { rows = try await panel.importMetadata { try await $0.importApple(link) } }
                            catch { linkFailed = true }
                        }
                    }.disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                if linkFailed {
                    Text(ru ? "Не удалось прочитать полный публичный список. Проверьте ссылку или выберите CSV."
                            : "Could not read the full public playlist. Check the link or choose CSV.")
                }
                Text(ru ? "Одна полная страница. Доступность треков не проверяется. Для CSV укажите число позиций. Столбцы: title, artist, position, apple_id."
                        : "One complete page only. Track availability is unverified. For CSV, enter the track count. Columns: title, artist, position, apple_id.").font(.caption)
            }
            if let baseline {
                Text("YouTube · \(baseline.targetId)").font(.headline)
                Text(ru ? "Укажите новое число позиций и выберите CSV того же плейлиста. Сравнение по ID. Добавление только после подтверждения, без удаления."
                        : "Enter the updated count and choose a CSV of the same playlist. Compare by ID. Adding requires confirmation. Nothing is removed.")
            }
            Text(ru ? "Локальная проверка CSV · UTF-8 до 256 КиБ" : "Local CSV review · UTF-8 up to 256 KiB")
            HStack {
                TextField(ru ? "Всего в источнике" : "Source track count", text: $count)
                    .frame(width: 155).onChange(of: count) { _ in rows = []; plan = nil; missingIDs = nil; issue = nil }
                Button(ru ? "Выбрать файл…" : "Choose file…") {
                    let picker = NSOpenPanel()
                    picker.allowedContentTypes = [.commaSeparatedText]
                    guard picker.runModal() == .OK, let file = picker.url else { return }
                    failed = false
                    linkFailed = false
                    link = ""
                    plan = nil
                    missingIDs = nil
                    issue = nil
                    rows = []
                    Task {
                        do { rows = try await panel.importMetadata { try await $0.importCSV(file, expected: Int(count)) } }
                        catch { failed = true }
                    }
                }
                .disabled((baseline != nil || !count.isEmpty) && !(1...10000).contains(Int(count) ?? 0))
                if panel.busy || comparing { ProgressView().controlSize(.small) }
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("csv.close")
            }
            if failed {
                Text(ru ? "Проверьте файл, заголовки CSV и запуск движка." : "Check the file, CSV headers and engine startup.")
            }
            HStack {
                Text(ru ? "Позиций: \(rows.count)" : "Rows: \(rows.count)")
                if let first = rows.first {
                    SaveCSVButton(panel: panel, ru: ru, importId: first.importId, partial: first.partial)
                }
                if reverse && !rows.isEmpty {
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
                if let baseline {
                    if let plan {
                        Text(plan.summary(ru)).font(.callout)
                        Button(ru ? "Сохранить сравнение JSON…" : "Save comparison JSON…") {
                            exportFailed = false
                            exporting = true
                        }
                        .fileExporter(isPresented: $exporting,
                                      document: ReportFile(plan.report(target: baseline.targetId, rows: rows)),
                                      contentType: .json, defaultFilename: "Potok-Delta") { result in
                            if case .failure = result { exportFailed = true }
                        }
                        if exportFailed { Text(ru ? "Не удалось сохранить сравнение." : "Could not save comparison.") }
                    }
                    if !partial {
                        HStack {
                            Button(ru ? "Обновить сравнение" : "Refresh comparison") {
                                compare(baseline, api: api)
                            }.keyboardShortcut(.defaultAction)
                            Button(missingIDs == nil ? (ru ? "Показать план" : "Show missing tracks")
                                                     : (ru ? "Обновить план" : "Refresh plan")) {
                                compare(baseline, api: api, missingOnly: true)
                            }
                        }
                    }
                    if let missingIDs {
                        CSVSyncControls(api: api, panel: panel, draft: baseline, rows: rows, ids: missingIDs,
                                        account: panel.status?.accounts.youtube?.name, accountGeneration: panel.statusGeneration, ru: ru)
                            .id(id).id(baseline.id).id(baseline.revision).id(baseline.targetId)
                            .id(panel.status?.accounts.youtube?.name)
                    }
                    if let issue {
                        if issue == .forbidden || issue == .http(401) || issue == .http(404) {
                            Text(ru ? "Цель недоступна. Проверьте аккаунт и плейлист." : "Target unavailable. Check the account and playlist.")
                        } else if issue == .busy {
                            Text(ru ? "409 · Данные устарели или не проверены. Повторите проверку."
                                    : "409 · Stale or unverified data. Start a fresh review.")
                        } else { Text(AccountPlaylists.message(issue, ru: ru)) }
                    }
                } else {
                    ImportTarget(api: api, status: panel.status, ru: ru, source: "csv", id: id, partial: partial,
                                 reverse: reverse, compareCSV: apple || reverse ? nil : beginComparison)
                }
            }
            List(rows.filter { missingIDs == nil || missingIDs?[$0.position] != nil }) { track in
                HStack {
                    Text(String(track.position)).monospacedDigit()
                    if let id = missingIDs?[track.position] { Text(id).monospaced().textSelection(.enabled) }
                    if let plan, plan.states.indices.contains(track.position - 1) {
                        Text(plan.states[track.position - 1].label(ru)).font(.caption.bold())
                    }
                    Text(track.title.isEmpty ? track.ids.values.sorted().joined(separator: " · ") : track.title)
                    Text(track.artist).foregroundStyle(.secondary)
                    if track.unavailable { Text(ru ? "Недоступно" : "Unavailable") }
                }
            }
        }
        .padding().frame(width: 520, height: apple || baseline != nil ? 490 : 360)
        .disabled(panel.busy || comparing).interactiveDismissDisabled(comparing || panel.busy)
    }
}

extension AccountConnection.CSVSync.Outcome {
    func label(_ ru: Bool) -> String {
        switch self {
        case .accepted: return ru ? "Принято" : "Accepted"
        case .uncertain: return ru ? "Результат неизвестен" : "Uncertain"
        case .notSent: return ru ? "Не отправлено" : "Not sent"
        }
    }
}

@MainActor
struct CSVSyncControls: View {
    let api: AccountConnection
    @ObservedObject var panel: AccountPanel
    let draft: AccountConnection.Preview
    let rows: [AccountProcess.CSVRow]
    let ids: [Int: String]
    let account: String?
    let accountGeneration: Int
    let ru: Bool
    private var limit: Int { AccountConnection.CSVSync.limit }
    @StateObject private var sync = AccountConnection.CSVSync()
    @State private var showing = false
    @State private var selection = AccountConnection.SyncSubsetSelection()
    @State private var showingSelection = false
    @State private var confirmSubsetApply = false
    @StateObject private var subsetConsent = AccountConnection.CSVSubsetConsent()
    @StateObject private var savedSync = AccountConnection.SyncHistoryScreen()
    @State private var choosingSubset = false
    @State private var checkingNext = false
    @State private var nextNeedsRefresh = false

    init(api: AccountConnection, panel: AccountPanel, draft: AccountConnection.Preview,
         rows: [AccountProcess.CSVRow], ids: [Int:String], account: String?, accountGeneration: Int, ru: Bool) {
        self.api = api
        self.panel = panel
        self.draft = draft
        self.rows = rows
        self.ids = ids
        self.account = account
        self.accountGeneration = accountGeneration
        self.ru = ru
    }

    var body: some View {
        VStack(alignment: .leading) {
            let summary = AccountConnection.SyncProgressSummary(
                ids: ids, rows: savedSync.loadedContext == historyContext ? savedSync.rows : [],
                contextVerified: historyContext != nil && savedSync.loadedContext == historyContext && !savedSync.failed,
                active: savedSync.active)
            Text(ru ? "Осталось по последней сверке: \(summary.remaining)" : "Remaining at last check: \(summary.remaining)")
            if savedSync.loadedContext == historyContext && !savedSync.rows.isEmpty {
                Text(ru ? "Последняя партия: принято \(summary.accepted), неопределённо \(summary.uncertain), не отправлено \(summary.notSent)"
                        : "Last batch: accepted \(summary.accepted), uncertain \(summary.uncertain), not sent \(summary.notSent)")
                Text(ru ? "Общее число принятых за все партии недоступно." : "Total accepted across all batches is unavailable.")
                    .font(.caption)
            }
            if let estimate = summary.minimumConfirmations {
                Text(ru ? "Для плана по последней сверке: минимум \(estimate) подтверждений при полных партиях до 10. При меньших партиях потребуется больше; план может измениться, перенос не гарантирован."
                        : "For the plan at last check: at least \(estimate) confirmations with full batches of up to 10. Smaller batches need more; the plan may change and transfer is not guaranteed.")
                    .font(.caption)
            }
            if let next = summary.next, next > 0 {
                Text(ru ? "Следующая партия: до \(next), с новым подтверждением." : "Next batch: up to \(next), with new confirmation.")
            } else {
                Text(ru ? "Для проверки завершения или продолжения обновите план и сверьте цель."
                        : "Refresh the plan and recheck the target before completing or continuing.")
                    .font(.caption)
            }
            if !savedSync.rows.isEmpty {
                Text(ru ? "Сохранённый результат · только чтение" : "Saved result · read only").font(.headline)
                ForEach(savedSync.rows, id: \.position) { row in
                    Text("#\(row.position) · " + row.status.label(ru))
                }
            } else if savedSync.failed {
                Text(ru ? "История недоступна или относится к другому заданию." : "History unavailable or belongs to another job.")
            }
            if !ids.isEmpty {
                Button(ru ? "Выбрать следующие до 10" : "Select next up to 10") { selectNext() }
                    .disabled(checkingNext || subsetConsent.busy || subsetConsent.running || sync.running || panel.busy || historyContext == nil)
                if checkingNext { ProgressView(ru ? "Проверяем план…" : "Checking plan…") }
                if nextNeedsRefresh {
                    Text(ru ? "План изменился или результат не подтверждён. Закройте результат и обновите план."
                            : "The plan changed or an outcome is unverified. Close the result and refresh the plan.")
                        .font(.caption)
                }
            }
            if let account, !account.isEmpty, (1...limit).contains(ids.count), !choosingSubset {
                Button(sync.submitted ? (ru ? "Результат…" : "Result…") : (ru ? "Проверить и добавить…" : "Review and add…")) {
                    showing = true
                    if !sync.submitted { Task { await sync.prepare(api, draft, rows, ids: ids) } }
                    else if sync.canRead { Task { await sync.refresh(api) } }
                }
                .disabled(checkingNext || nextNeedsRefresh)
                .sheet(isPresented: $showing) { details(account) }
            } else if !ids.isEmpty && (ids.count > limit || choosingSubset) {
                Text(ru ? "Выберите до 10 позиций. Перенос потребует подтверждения."
                        : "Select up to 10 positions. Transfer requires confirmation.")
                Text(ru ? "Выбрано \(selection.selected.count) из \(limit)"
                        : "Selected \(selection.selected.count) of \(limit)")
                ScrollView {
                    LazyVStack(alignment: .leading) {
                        ForEach(ids.keys.sorted(), id: \.self) { position in
                            Toggle(isOn: Binding(get: { selection.selected.contains(position) }, set: {
                                selection.set(position, selected: $0)
                            })) {
                                VStack(alignment: .leading) {
                                    Text("#\(position) · \(rows.first(where: { $0.position == position })?.title ?? "")")
                                    Text(ids[position] ?? "").monospaced()
                                }
                            }.toggleStyle(.checkbox)
                                .disabled(checkingNext || nextNeedsRefresh || (selection.selected.count >= limit && !selection.selected.contains(position)))
                        }
                    }
                }.frame(maxHeight: 220)
                if let account, !account.isEmpty {
                    Button(ru ? "Проверить выбор…" : "Review selection…") {
                        showingSelection = true
                        let chosen = selection.ordered
                        let owner = subsetOwnerContext
                        Task { await subsetConsent.prepare(api, draft, rows: rows, full: ids, selected: chosen, ownerContext:owner) }
                    }.disabled(selection.selected.isEmpty || subsetConsent.busy || checkingNext || nextNeedsRefresh)
                    .sheet(isPresented: $showingSelection, onDismiss: {
                        subsetConsent.invalidate()
                        Task { await savedSync.load(historyContext) { try await panel.history() } }
                    }) {
                        subsetDetails(account)
                    }
                } else {
                    Text(ru ? "Проверьте аккаунт YouTube." : "Check the YouTube account.")
                }
            } else {
                Text(ids.isEmpty ? (ru ? "Нет подтверждённых пропусков." : "No confirmed missing tracks.")
                     : (ru ? "Проверьте аккаунт YouTube." : "Check the YouTube account."))
            }
        }
        .task(id: historyContext) {
            await savedSync.load(historyContext) { try await panel.history() }
        }
        .onDisappear { savedSync.clear() }
        .onAppear { updateSelection() }
        .onChange(of: selection.ordered) { _ in subsetConsent.invalidate(); showingSelection = false }
        .onChange(of: ids) { _ in updateSelection() }
        .onChange(of: accountGeneration) { _ in updateSelection() }
        .onChange(of: draft.id) { _ in updateSelection() }
        .onChange(of: draft.revision) { _ in updateSelection() }
        .onChange(of: draft.targetId) { _ in updateSelection() }
        .onChange(of: rows.first?.importId) { _ in updateSelection() }
    }

    private var historyContext: AccountConnection.SyncHistoryScreen.Context? {
        guard let account, !account.isEmpty, let source = rows.first?.importId, let revision = draft.revision else { return nil }
        return .init(parent:draft.id, source:source, target:draft.targetId, revision:revision,
                     account:account, generation:accountGeneration)
    }

    private func updateSelection() {
        subsetConsent.invalidate()
        showingSelection = false
        choosingSubset = false; nextNeedsRefresh = false
        selection.update(ids: ids, context: selectionContext)
    }

    private var selectionContext: String {
        "\(draft.id.uuidString)|\(draft.revision ?? -1)|\(draft.targetId)|\(rows.first?.importId ?? "")|\(accountGeneration)"
    }

    private func selectNext() {
        guard !checkingNext, let context = historyContext else { return }
        let expected = selectionContext
        checkingNext = true; nextNeedsRefresh = false
        Task {
            defer { checkingNext = false }
            do {
                let history = try await panel.history()
                let fresh = try await api.missingPlan(draft, rows:rows)
                guard selection.selectNext(verified:fresh, context:expected, history:history,
                                           parent:context.parent, source:context.source,
                                           parentSource:draft.sourceId, target:context.target, revision:context.revision) else {
                    selection.clear(); nextNeedsRefresh = true; return
                }
                choosingSubset = true
            } catch { selection.clear(); nextNeedsRefresh = true }
        }
    }

    private var subsetOwnerContext: String { "\(accountGeneration)|\(account ?? "")" }

    private func subsetDetails(_ name: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("YouTube · \(name)").font(.headline)
            Text((ru ? "Плейлист: " : "Playlist: ") + draft.targetId).textSelection(.enabled)
            if subsetConsent.busy { ProgressView(ru ? "Проверка…" : "Checking…") }
            if let issue = subsetConsent.issue { Text(AccountPlaylists.message(issue, ru: ru)) }
            if !subsetConsent.items.isEmpty {
                Text(ru ? "Позиций: \(subsetConsent.items.count)" : "Positions: \(subsetConsent.items.count)")
                ScrollView {
                    VStack(alignment: .leading) {
                        ForEach(subsetConsent.items, id: \.position) { item in
                            Text("#\(item.position) · \(item.id)").monospaced().textSelection(.enabled)
                        }
                    }
                }.frame(maxHeight: 220)
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    if let deadline = subsetConsent.expires {
                        Text(ru ? "Действует до \(deadline.formatted(date: .omitted, time: .standard))"
                                : "Expires at \(deadline.formatted(date: .omitted, time: .standard))")
                        if context.date >= deadline { Text(ru ? "Срок истёк. Проверьте заново." : "Expired. Review again.") }
                        if !subsetConsent.reservationAttempted {
                            Button(ru ? "Перенести выбранные…" : "Transfer selected…") { confirmSubsetApply = true }
                                .disabled(subsetConsent.busy || context.date >= deadline)
                        }
                    }
                }
            }
            if subsetConsent.reservationUncertain || subsetConsent.startUncertain {
                Text(ru ? "Результат не подтверждён. Не повторяйте перенос; проверьте историю."
                        : "Outcome unconfirmed. Do not retry; check history.")
            }
            if !subsetConsent.outcomes.isEmpty {
                ForEach(subsetConsent.items, id: \.position) { item in
                    if let outcome = subsetConsent.outcomes[item.position] {
                        Text("#\(item.position) · " + outcome.label(ru))
                    }
                }
            }
            if subsetConsent.running {
                Text(subsetConsent.stopRequested
                     ? (ru ? "Остановка после текущего запроса…" : "Stopping after the current request…")
                     : (ru ? "Перенос выполняется…" : "Transfer in progress…"))
                Button(ru ? "Остановить" : "Stop") { Task { await subsetConsent.stop(api, ownerContext:subsetOwnerContext) } }
                    .disabled(subsetConsent.busy || subsetConsent.stopRequested)
            } else if subsetConsent.reservationRun != nil && subsetConsent.startAttempted {
                Button(ru ? "Проверить статус" : "Check status") { Task { await subsetConsent.refreshStatus(api, ownerContext:subsetOwnerContext) } }
                    .disabled(subsetConsent.busy)
            }
            Button(ru ? "Закрыть" : "Close") { subsetConsent.invalidate(); showingSelection = false }.keyboardShortcut(.cancelAction)
        }.padding().frame(width: 460)
        .interactiveDismissDisabled(subsetConsent.busy)
        .onDisappear { subsetConsent.invalidate() }
        .confirmationDialog(ru ? "Перенести выбранные позиции?" : "Transfer selected positions?", isPresented:$confirmSubsetApply) {
            Button(ru ? "Перенести" : "Transfer") {
                let owner = subsetOwnerContext
                let chosen = selection.ordered
                Task { await subsetConsent.apply(api, draft, rows:rows, full:ids, selected:chosen, ownerContext:owner, approved:true) }
            }
            Button(ru ? "Отмена" : "Cancel", role:.cancel) {}
        } message: {
            Text(ru ? "Аккаунт: \(name) · Цель: \(draft.targetId) · Позиций: \(subsetConsent.items.count). Переносится только показанная партия."
                    : "Account: \(name) · Target: \(draft.targetId) · Positions: \(subsetConsent.items.count). Only the displayed selection will transfer.")
        }
        .task(id: subsetConsent.running) {
            while subsetConsent.running && !Task.isCancelled {
                do { try await Task.sleep(nanoseconds:1_500_000_000) } catch { return }
                await subsetConsent.refreshStatus(api, ownerContext:subsetOwnerContext)
            }
        }
    }

    @ViewBuilder private var progressSummary: some View {
        if sync.running {
            Text(sync.stopping
                 ? (ru ? "Остановка после текущего запроса…" : "Stopping after the current request…")
                 : (ru ? "Идёт синхронизация…" : "Sync in progress…"))
        } else if !sync.outcomes.isEmpty {
            Text(ru ? "Обработка завершена · см. результат по позициям" : "Processing ended · check individual results")
        }
        if !sync.outcomes.isEmpty {
            let counts = sync.outcomes.values
            let accepted = counts.filter { $0 == .accepted }.count
            let uncertain = counts.filter { $0 == .uncertain }.count
            let pending = counts.filter { $0 == .notSent }.count
            Text(ru ? "Принято \(accepted) · Неясно \(uncertain) · Не отправлено \(pending)"
                    : "Accepted \(accepted) · Uncertain \(uncertain) · Not sent \(pending)")
        }
    }

    private func details(_ name: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("YouTube · \(name)").font(.headline)
            Text((ru ? "Плейлист: " : "Playlist: ") + draft.targetId).textSelection(.enabled)
            Text(ru ? "Треков: \(ids.count) из \(limit)" : "Tracks: \(ids.count) of \(limit)")
            ScrollView {
                ForEach(ids.keys.sorted(), id: \.self) { position in
                    VStack(alignment: .leading) {
                        Text("#\(position) · \(rows[position - 1].title)").lineLimit(2)
                        Text(ids[position] ?? "").monospaced()
                        if let outcome = sync.outcomes[position] { Text(outcome.label(ru)).bold() }
                    }.accessibilityElement(children: .combine)
                }
            }.frame(height: min(320, CGFloat(ids.count) * 78))
            progressSummary
            if sync.busy && !sync.running {
                ProgressView(ru ? "Подождите…" : "Please wait…").controlSize(.small)
            } else if let issue = sync.issue {
                if sync.submitted && sync.outcomes.isEmpty {
                    Text(ru ? "Результат не подтверждён. Не отправляйте повторно." : "Outcome unconfirmed. Do not resubmit.")
                }
                if case .retryAfter(let seconds) = issue {
                    Text(ru ? "429 · Лимит запросов. Подождите \(seconds) с." : "429 · Rate limit. Wait \(seconds) s.")
                } else if issue == .http(429) {
                    Text(ru ? "429 · Лимит запросов." : "429 · Rate limit reached.")
                } else if issue == .busy || issue == .forbidden || issue == .http(401) {
                    Text(ru ? "Проверьте доступ и получите новый план." : "Check access and request a fresh plan.")
                } else if issue != .offline && issue != .malformed {
                    Text(AccountPlaylists.message(issue, ru: ru))
                } else if !sync.submitted {
                    Text(ru ? "План не проверен. Обновите сравнение." : "Plan unverified. Refresh the comparison.")
                }
            }
            HStack {
                Button(sync.submitted ? (ru ? "Закрыть" : "Close") : (ru ? "Отмена" : "Cancel")) {
                    showing = false
                }.keyboardShortcut(.cancelAction)
                Spacer()
                if sync.running {
                    Button(ru ? "Остановить" : "Stop") { Task { await sync.stop(api) } }
                        .disabled(sync.stopping)
                        .accessibilityHint(ru ? "Текущий запрос завершится" : "The current request will finish")
                } else if sync.canRead {
                    Button(ru ? "Проверить статус" : "Check status") { Task { await sync.refresh(api) } }
                } else if !sync.submitted, let expires = sync.expires, sync.issue == nil {
                    TimelineView(.periodic(from: .now, by: 1)) { clock in
                        if clock.date < expires {
                            Button(ru ? "Добавить в плейлист" : "Add to playlist") { Task { await sync.confirm(api) } }
                        } else {
                            Text(ru ? "Срок истёк. Обновите план." : "Expired. Refresh the plan.")
                        }
                    }
                }
            }.disabled(sync.busy)
        }.padding().frame(width: 460).interactiveDismissDisabled(sync.busy)
        .task(id: sync.running) {
            while sync.running && !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 1_500_000_000) } catch { return }
                await sync.refresh(api)
            }
        }
    }
}
#endif
