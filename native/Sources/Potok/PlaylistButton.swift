#if DEBUG || POTOK_PREVIEW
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

struct AccountPlaylists: View {
    let panel: AccountPanel
    let service: AccountConnection.Service
    let name: String
    let ru: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var selected: AccountConnection.Playlist?
    @State private var tracks: [AccountConnection.Track] = []
    @State private var rows: [AccountConnection.Playlist] = []
    @State private var failure: AccountConnection.Failure?
    @State private var loading = true

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                if selected != nil {
                    Button(ru ? "Назад" : "Back") { selected = nil; loading = true }.disabled(loading)
                }
                Text(selected?.name ?? ((ru ? "Плейлисты · " : "Playlists · ") + name)).font(.headline).lineLimit(1)
                Spacer()
                Button(ru ? "Обновить" : "Refresh") { Task { await load() } }
                    .disabled(loading)
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                    .disabled(loading)
            }
            if loading {
                ProgressView(ru ? "Загрузка…" : "Loading…")
            } else if let failure {
                Text(Self.message(failure, ru: ru))
            } else if selected != nil {
                if tracks.isEmpty {
                    Text(ru ? "Нет треков" : "No tracks")
                } else {
                    List(tracks) { item in
                        HStack {
                            Text("\(item.position).")
                            Text([item.artist, item.title].filter { !$0.isEmpty }.joined(separator: " — "))
                            Spacer()
                            if item.unavailable { Text(ru ? "Недоступно" : "Unavailable") }
                        }.accessibilityElement(children: .combine)
                    }
                }
            } else if rows.isEmpty {
                Text(ru ? "Нет доступных плейлистов" : "No playlists available")
            } else {
                List(rows) { row in
                    Button { selected = row; loading = true } label: {
                        HStack {
                            Text(row.name)
                            Spacer()
                            if let count = row.count { Text(String(count)).monospacedDigit() }
                            Image(systemName: "chevron.right").accessibilityHidden(true)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
            Spacer(minLength: 0)
        }
        .padding().frame(width: 480, height: 340)
        .interactiveDismissDisabled(loading)
        .task(id: selected?.id) { await load() }
    }

    @MainActor private func load() async {
        tracks = []
        rows = []
        failure = nil
        loading = true
        defer { loading = false }
        do {
            if let selected { tracks = try await panel.tracks(service, playlist: selected) }
            else { rows = try await panel.playlists(service) }
        }
        catch { failure = error as? AccountConnection.Failure ?? .offline }
    }

    static func message(_ error: AccountConnection.Failure, ru: Bool) -> String {
        switch error {
        case .http(401): return ru ? "401 · Войдите в аккаунт заново." : "401 · Sign in again."
        case .premiumUnverified: return ru ? "403 · Spotify Personal требует Premium. Spotify не подтвердил статус подписки (product). Чтение и запись недоступны."
                                           : "403 · Spotify Personal requires Premium. Spotify did not confirm the subscription (product). Reading and writing are disabled."
        case .forbidden: return ru ? "403 · Доступ запрещён. Проверьте аккаунт и разрешения."
                                   : "403 · Access denied. Check the account and permissions."
        case .retryAfter(let seconds): return ru ? "429 · Повторите через \(seconds) с." : "429 · Retry after \(seconds) s."
        case .http(404): return ru ? "Черновик недоступен в этом сеансе." : "Draft unavailable in this session."
        case .http(429): return ru ? "429 · Лимит запросов. Повторите позже." : "429 · Rate limit reached. Try later."
        case .busy: return ru ? "409 · Обновите статус аккаунта." : "409 · Refresh account status."
        default: return ru ? "Не удалось получить список." : "Could not load playlists."
        }
    }
}
#endif
