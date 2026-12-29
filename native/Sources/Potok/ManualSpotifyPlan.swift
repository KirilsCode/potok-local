#if DEBUG || POTOK_PREVIEW
import SwiftUI

struct ManualSpotifyPlan {
    enum Mark { case uncertain, missing, pending, seen }
    struct Item: Identifiable {
        let id: Int
        let title, artist: String
        let spotifyID, youtubeID: String?
        let unavailable: Bool
        var candidateID: String? = nil
        var present = false
        var key: String {
            if let spotifyID { return "spotify:" + spotifyID }
            if let youtubeID { return "youtube:" + youtubeID }
            return "row:\(id)"
        }
        var link: URL? {
            guard !unavailable else { return nil }
            if let spotifyID, spotifyID.range(of: #"^[A-Za-z0-9]{22}\z"#, options: .regularExpression) != nil {
                return URL(string: "https://open.spotify.com/track/" + spotifyID)
            }
            let query = (title + " " + artist).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !query.isEmpty, query != ".", query != "..",
                  let encoded = query.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
            return URL(string: "https://open.spotify.com/search/" + encoded)
        }
    }

    static func playlist(_ input: String) -> URL? {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.range(of: #"^https://open\.spotify\.com/(?:intl-[a-z-]+/)?playlist/[A-Za-z0-9]{22}/?(?:\?[^#\s]*)?\z"#,
                          options: .regularExpression) != nil, let id = URL(string: value)?.lastPathComponent else { return nil }
        return URL(string: "https://open.spotify.com/playlist/" + id)
    }

    let target: URL
    private var marks: [String: Mark] = [:]
    init(target: URL) { self.target = target }
    subscript(_ item: Item) -> Mark {
        get { marks[item.key] ?? .uncertain }
        set { marks[item.key] = newValue }
    }
}

struct ManualSpotifyButton: View {
    let ru: Bool
    let items: [ManualSpotifyPlan.Item]
    var targetID: String? = nil
    @State private var showing = false

    var body: some View {
        Button(ru ? "Ручной план Spotify…" : "Manual Spotify plan…") { showing = true }
            .sheet(isPresented: $showing) {
                ManualSpotifySheet(ru: ru, items: items, targetID: targetID)
            }
    }
}

private struct ManualSpotifySheet: View {
    let ru: Bool
    let items: [ManualSpotifyPlan.Item]
    let targetID: String?
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var plan: ManualSpotifyPlan?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(ru ? "Spotify · ручная проверка" : "Spotify · manual review").font(.headline)
            Text(ru ? "Только показанные строки. Отметки действуют до закрытия окна. Повторы одного ID используют общую отметку."
                    : "Displayed rows only. Marks expire when this window closes. Repeated IDs share a mark.")
            if let current = plan {
                Link(ru ? "Снова проверить плейлист в Spotify" : "Recheck playlist in Spotify", destination: current.target)
                Text(current.target.lastPathComponent).textSelection(.enabled)
                Text(ru ? "Сначала проверьте цель. Если трека нет, в Spotify выберите «… → Добавить в плейлист». Затем снова откройте цель и проверьте результат вручную."
                        : "Check the target first. If absent, use … → Add to playlist in Spotify. Reopen the target and check manually.")
                List(items) { item in
                    HStack {
                        VStack(alignment: .leading) {
                            Text("\(item.id). \(item.title) — \(item.artist)").lineLimit(2)
                            if let id = item.candidateID {
                                let label = item.present ? (ru ? "ID в снимке" : "ID in snapshot") : (ru ? "Кандидат" : "Candidate")
                                Text("\(label) · \(id)").font(.caption).textSelection(.enabled)
                            }
                        }
                        Spacer()
                        if let url = item.link {
                            if (!item.present && current[item] == .uncertain) || current[item] == .missing {
                                Link(item.spotifyID == nil ? (ru ? "Поиск" : "Search") : "Spotify", destination: url)
                            }
                            Picker(ru ? "Моя отметка" : "My mark", selection: Binding(
                                get: { current[item] }, set: { plan?[item] = $0 })) {
                                Text(ru ? "Неизвестно" : "Unknown").tag(ManualSpotifyPlan.Mark.uncertain)
                                Text(ru ? "Не нашёл" : "Not found").tag(ManualSpotifyPlan.Mark.missing)
                                Text(ru ? "Перепроверить" : "Recheck").tag(ManualSpotifyPlan.Mark.pending)
                                Text(ru ? "Вижу в цели" : "Seen in target").tag(ManualSpotifyPlan.Mark.seen)
                            }.labelsHidden().frame(width: 145)
                        } else { Text(ru ? "Недоступно" : "Unavailable") }
                    }
                }.frame(height: 240)
            } else {
                if targetID == nil {
                    TextField("https://open.spotify.com/playlist/…", text: $input)
                }
                let url = ManualSpotifyPlan.playlist(targetID.map { "https://open.spotify.com/playlist/" + $0 } ?? input)
                if let url {
                    Link(url.absoluteString, destination: url)
                    Button(ru ? "Подтвердить цель и план (\(items.count))" : "Confirm target and plan (\(items.count))") {
                        plan = ManualSpotifyPlan(target: url)
                    }
                } else {
                    Text(ru ? "Вставьте ссылку на свой плейлист Spotify." : "Paste a link to your own Spotify playlist.")
                }
            }
            Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
        }.padding().frame(width: 570)
    }
}
#endif
