import SwiftUI

@main
struct PotokApp: App {
    var body: some Scene {
        Window("Potok", id: "playlists") {
            PlaylistSelection()
        }
        .defaultSize(width: 560, height: 400)
    }
}

private struct DemoPlaylist: Identifiable {
    let id: String
    let ru: String
    let en: String
    let count: Int

    static let spotify = [
        DemoPlaylist(id: "sp-slow", ru: "Тихий час", en: "Quiet Hour", count: 8),
        DemoPlaylist(id: "sp-night", ru: "Ночное радио", en: "Night Radio", count: 8),
        DemoPlaylist(id: "sp-city", ru: "Город в движении", en: "City in Motion", count: 6)
    ]
    static let youtube = [
        DemoPlaylist(id: "yt-night", ru: "Ночное радио", en: "Night Radio", count: 7),
        DemoPlaylist(id: "yt-city", ru: "Город в движении", en: "City in Motion", count: 5),
        DemoPlaylist(id: "yt-sunday", ru: "Воскресное утро", en: "Sunday Morning", count: 5)
    ]
}

struct DemoSelection {
    private(set) var spotifyFirst = true
    var sourceID = "sp-slow"
    var destinationID = "yt-night"

    mutating func swapDirection() {
        spotifyFirst.toggle()
        (sourceID, destinationID) = (destinationID, sourceID)
    }
}

private struct PlaylistSelection: View {
    @Environment(\.locale) private var locale
    @State private var selection = DemoSelection()

    private var russian: Bool { locale.language.languageCode?.identifier == "ru" }

    var body: some View {
        Form {
            Section {
                playlistPicker(source: true)
                playlistPicker(source: false)
            } header: {
                Text(russian ? "Демо-плейлисты" : "Demo playlists")
            } footer: {
                Text(russian ? "Демо без подключения к аккаунтам. Плейлисты не изменятся."
                             : "This demo uses no accounts and leaves playlists unchanged.")
            }
            Button {
                selection.swapDirection()
            } label: {
                Label(russian ? "Поменять местами" : "Swap source and destination",
                      systemImage: "arrow.up.arrow.down")
            }
            .accessibilityHint(Text(russian ? "Сохраняет выбор плейлистов в обоих сервисах."
                                            : "Keeps the selected playlist for each service."))
        }
        .formStyle(.grouped)
        .frame(minWidth: 440, minHeight: 320)
    }

    private func playlistPicker(source: Bool) -> some View {
        let spotify = source == selection.spotifyFirst
        let service = spotify ? "Spotify" : "YouTube Music"
        let role = source ? (russian ? "Откуда" : "Source") : (russian ? "Куда" : "Destination")
        return Picker(selection: source ? $selection.sourceID : $selection.destinationID) {
            ForEach(spotify ? DemoPlaylist.spotify : DemoPlaylist.youtube) { playlist in
                let name = russian ? playlist.ru : playlist.en
                let unit = russian ? "треков" : "tracks"
                Text("\(name) · \(playlist.count) \(unit)").tag(playlist.id)
            }
        } label: {
            Text("\(role) · \(service)")
        }
        .pickerStyle(.menu)
    }
}
