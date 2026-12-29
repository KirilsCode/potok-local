#if DEBUG
import SwiftUI

@MainActor
struct AccountPreview: View {
    let api: AccountConnection
    let ru: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var spotify: [AccountConnection.Playlist] = []
    @State private var youtube: [AccountConnection.Playlist] = []
    @State private var sp = ""
    @State private var yt = ""
    @State private var reverse = false
    @State private var loading = true
    @State private var draft: AccountConnection.Preview?
    @State private var failure: AccountConnection.Failure?
    @State private var running = false

    @State private var conflict = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(ru ? "Черновик · без записи в сервисы" : "Draft · no playlist writes").font(.headline)
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                    .disabled(loading)
            }
            if spotify.isEmpty || youtube.isEmpty {
                if !loading {
                    if failure == nil { Text(ru ? "Нужны плейлисты обоих сервисов." : "Both services need accessible playlists.") }
                    Button(ru ? "Обновить" : "Refresh") { Task { await load() } }
                }
            } else {
                VStack {
                    Picker(ru ? "Направление" : "Direction", selection: $reverse) {
                        Text("Spotify → YouTube").tag(false)
                        Text("YouTube → Spotify").tag(true)
                    }.pickerStyle(.segmented)
                    picker("Spotify", spotify, $sp)
                    picker("YouTube", youtube, $yt)
                }
                .disabled(running || loading)
                .onChange(of: [sp, yt, String(reverse)]) { _ in draft = nil; failure = nil; conflict = false }
                if draft?.status == "ready" {
                    Button(ru ? "Обновить черновик" : "Refresh draft") { running = true }
                        .disabled(loading || running)
                } else if !running {
                    Button(ru ? "Проверить совпадения" : "Preview matches") { running = true }
                        .disabled(sp.isEmpty || yt.isEmpty)
                }
            }
            if loading { ProgressView().controlSize(.small) }
            if let failure {
                Text(AccountPlaylists.message(failure, ru: ru))
            } else if let draft {
                if conflict {
                    Text(ru ? "Конфликт. Показаны текущие решения. Изменение не применено."
                            : "Conflict. Showing current decisions. Your change was not applied.")
                }
                results(draft)
            }
            Spacer(minLength: 0)
        }
        .padding().frame(width: 540, height: 430)
        .interactiveDismissDisabled(loading)
        .task { await load() }
        .task(id: running) { if running { await preview() } }
    }

    private func picker(_ name: String, _ lists: [AccountConnection.Playlist], _ selection: Binding<String>) -> some View {
        Picker(name, selection: selection) {
            Text(ru ? "Выберите плейлист" : "Choose a playlist").tag("")
            ForEach(lists) { Text($0.name).tag($0.id) }
        }
    }

    @ViewBuilder private func results(_ draft: AccountConnection.Preview) -> some View {
        if draft.status == "partial" {
            let target = draft.targetExpected != nil
            let label = target ? (ru ? "Цель" : "Target") : (ru ? "Источник" : "Source")
            let expected = target ? draft.targetExpected : draft.sourceExpected
            let received = target ? draft.targetReceived : draft.sourceReceived
            Text(ru ? "Неполное чтение. Сопоставление остановлено." : "Incomplete read. Matching stopped.")
            if let received, let expected { Text("\(label) · \(received) / \(expected)") }
        } else if draft.status == "preparing" {
            Text((ru ? "Обработано " : "Processed ") + String(draft.processed))
        } else if let rows = draft.rows {
            if rows.isEmpty { Text(ru ? "Нет треков" : "No tracks") }
            List(rows, id: \.position) { row in
                VStack(alignment: .leading) {
                    Text("\(row.position ?? 0). \(label(row.source))").bold()
                    Text(DemoReviewView.status(row.status, russian: ru)).foregroundStyle(.secondary)
                    if let position = row.position {
                        switch draft.decision(at: position) {
                        case .selected(let id):
                            if let chosen = row.options.first(where: { $0.id == id }) {
                                Text((ru ? "Выбрано · " : "Selected · ") + label(chosen))
                            }
                        case .skipped: Text(ru ? "Пропущено" : "Skipped")
                        case nil:
                            if let match = row.match { Text("→ " + label(match)) }
                        }
                        Menu(ru ? "Изменить" : "Edit") {
                            ForEach(row.options.indices, id: \.self) { index in
                                let option = row.options[index]
                                if let id = option.id, option.unavailable != true {
                                    Button(label(option)) { decide(draft, position, id) }
                                }
                            }
                            Button(ru ? "Пропустить" : "Skip") { decide(draft, position, nil) }
                        }
                        .disabled(loading || running || draft.revision == nil)
                    }
                }.accessibilityElement(children: .contain)
            }
        }
    }

    private func label(_ track: DemoDraft.Track) -> String {
        [track.artist, track.title].filter { !$0.isEmpty }.joined(separator: " — ")
    }

    private func load() async {
        loading = true
        failure = nil
        defer { loading = false }
        do {
            spotify = try await api.playlists(.spotify)
            youtube = try await api.playlists(.youtube)
        } catch { failure = error as? AccountConnection.Failure ?? .offline }
    }

    private func decide(_ snapshot: AccountConnection.Preview, _ position: Int, _ id: String?) {
        guard !loading, !running, draft?.id == snapshot.id, draft?.revision == snapshot.revision else { return }
        loading = true
        conflict = false
        Task {
            defer { loading = false }
            do {
                let result = try await api.decide(snapshot, position: position, candidateID: id)
                draft = result.0
                conflict = result.1
            } catch { failure = error as? AccountConnection.Failure ?? .offline }
        }
    }

    private func preview() async {
        if draft?.status != "ready" { draft = nil }
        conflict = false
        failure = nil
        defer { loading = false; running = false }
        do {
            repeat {
                try Task.checkCancellation()
                loading = true
                draft = try await api.preview(source: reverse ? .youtube : .spotify,
                                              spotify: sp, youtube: yt, id: draft?.id)
                loading = false
                if draft?.status != "preparing" { return }
                try await Task.sleep(for: .seconds(1))
            } while true
        } catch { failure = error as? AccountConnection.Failure ?? .offline }
    }
}
#endif
