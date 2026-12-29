#if DEBUG
import SwiftUI

struct PlaylistButton: View {
    let panel: AccountPanel
    let service: AccountConnection.Service
    let name: String
    let ru: Bool
    @State private var showing = false

    var body: some View {
        Button(ru ? "Плейлисты" : "Playlists") { showing = true }
            .accessibilityLabel((ru ? "Плейлисты " : "Playlists ") + name)
            .sheet(isPresented: $showing) {
                AccountPlaylists(panel: panel, service: service, name: name, ru: ru)
            }
    }
}

private struct AccountPlaylists: View {
    let panel: AccountPanel
    let service: AccountConnection.Service
    let name: String
    let ru: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var rows: [AccountConnection.Playlist] = []
    @State private var failure: AccountConnection.Failure?
    @State private var loading = true

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text((ru ? "Плейлисты · " : "Playlists · ") + name).font(.headline)
                Spacer()
                Button(ru ? "Обновить" : "Refresh") { Task { await load() } }
                    .disabled(loading)
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                    .disabled(loading)
            }
            if loading {
                ProgressView(ru ? "Загрузка…" : "Loading…")
            } else if let failure {
                Text(message(failure))
            } else if rows.isEmpty {
                Text(ru ? "Нет доступных плейлистов" : "No playlists available")
            } else {
                List(rows) { row in
                    HStack {
                        Text(row.name)
                        Spacer()
                        if let count = row.count { Text(String(count)).monospacedDigit() }
                    }.accessibilityElement(children: .combine)
                }
            }
            Spacer(minLength: 0)
        }
        .padding().frame(width: 480, height: 340)
        .interactiveDismissDisabled(loading)
        .task { await load() }
    }

    @MainActor private func load() async {
        rows = []
        failure = nil
        loading = true
        defer { loading = false }
        do { rows = try await panel.playlists(service) }
        catch { failure = error as? AccountConnection.Failure ?? .offline }
    }

    private func message(_ error: AccountConnection.Failure) -> String {
        switch error {
        case .http(401): return ru ? "401 · Войдите в аккаунт заново." : "401 · Sign in again."
        case .premiumUnverified: return ru ? "403 · Spotify не подтвердил Premium. Без подтверждения список недоступен."
                                           : "403 · Spotify Premium could not be verified. Playlist access requires confirmation."
        case .forbidden: return ru ? "403 · Доступ запрещён. Проверьте аккаунт и разрешения."
                                   : "403 · Access denied. Check the account and permissions."
        case .http(429): return ru ? "429 · Лимит запросов. Повторите позже." : "429 · Rate limit reached. Try later."
        case .busy: return ru ? "409 · Обновите статус аккаунта." : "409 · Refresh account status."
        default: return ru ? "Не удалось получить список." : "Could not load playlists."
        }
    }
}
#endif
