#if DEBUG
import SwiftUI

@MainActor
final class AccountPanel: ObservableObject {
    typealias Service = AccountConnection.Service
    enum Action { case refresh, connect(Service), disconnect(Service) }
    enum Notice { case browser, denied, unavailable, failed }
    @Published private(set) var status: AccountConnection.Status?
    @Published private(set) var notice: Notice?
    @Published private(set) var busy = false
    private var owner: AccountProcess?
    private var api: AccountConnection?

    init(api: AccountConnection? = nil) { self.api = api }

    func account(_ service: Service) -> AccountConnection.Status.Account? {
        service == .spotify ? status?.accounts.spotify : status?.accounts.youtube
    }

    func canConnect(_ service: Service) -> Bool {
        guard let status, account(service) == nil else { return false }
        return service == .spotify ? status.configured.spotify : status.configured.youtube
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
            case .disconnect(let service):
                guard account(service) != nil else { return }
                try await api.disconnect(service)
            }
            status = try await api.status()
        } catch {
            status = nil
            if error is AccountProcess.Failure {
                notice = .unavailable
            } else {
                switch error as? AccountConnection.Failure {
                case .forbidden, .http(401): notice = .denied
                case .offline: notice = .unavailable
                default: notice = .failed
                }
            }
            await stop()
        }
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
    @State private var pending: AccountConnection.Service?
    private var ru: Bool { locale.language.languageCode?.identifier == "ru" }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(ru ? "Аккаунты · профиль разработчика" : "Accounts · developer profile").font(.headline)
                Spacer()
                if panel.busy { ProgressView().controlSize(.small) }
                Button(ru ? "Обновить" : "Refresh") { Task { await panel.perform(.refresh) } }
                    .keyboardShortcut("r")
            }
            if panel.status != nil {
                row(.spotify, "Spotify")
                row(.youtube, "YouTube")
            }
            switch panel.notice {
            case .browser: Text(ru ? "Завершите вход в браузере и обновите статус." : "Finish in your browser, then refresh.")
            case .denied: Text(ru ? "Доступ запрещён." : "Access denied.")
            case .unavailable: Text(ru ? "Движок недоступен. Проверьте Node, профиль и порт 4317." : "Engine unavailable. Check Node, the profile and port 4317.")
            case .failed: Text(ru ? "Операция не выполнена. Обновите статус." : "Operation failed. Refresh status.")
            case nil: EmptyView()
            }
            Spacer()
        }
        .padding().frame(minWidth: 530, minHeight: 320)
        .disabled(panel.busy)
        .task { await panel.perform(.refresh) }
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
                        Text(ru ? "OAuth не настроен. Ввод Client ID пока недоступен."
                                : "OAuth is not configured. Client ID entry is unavailable.")
                    }
                }
                Spacer()
                if panel.account(service) != nil {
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
#endif
