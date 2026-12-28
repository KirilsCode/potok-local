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

struct DemoPlaylist {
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

struct DemoSelection: Equatable {
    private(set) var spotifyFirst = true
    var sourceID = "sp-slow"
    var destinationID = "yt-night"

    mutating func swapDirection() {
        spotifyFirst.toggle()
        (sourceID, destinationID) = (destinationID, sourceID)
    }
}

@MainActor
private struct PlaylistSelection: View {
    @Environment(\.locale) private var locale
    @StateObject private var library = DemoLibrary()
    #if DEBUG
    @StateObject private var controller = DemoController(engine: DemoEngine { SimulatedDemoChild($0) })
    #endif
    private struct Load: Equatable {
        var useServer = false
        var revision = 0
    }
    @State private var load = Load()
    @StateObject private var review = DemoReviewModel()
    @State private var showingReview = false

    private var russian: Bool { locale.language.languageCode?.identifier == "ru" }

    var body: some View {
        Form {
            #if DEBUG
            if ProcessInfo.processInfo.environment["POTOK_DEMO_LIFECYCLE"] == "1" {
                DemoControls(controller: controller, russian: russian)
            } else {
                serverControls
            }
            #else
            serverControls
            #endif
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
                library.selection.swapDirection()
            } label: {
                Label(russian ? "Поменять местами" : "Swap source and destination",
                      systemImage: "arrow.up.arrow.down")
            }
            .accessibilityHint(Text(russian ? "Сохраняет выбор плейлистов в обоих сервисах."
                                            : "Keeps the selected playlist for each service."))
        }
        .formStyle(.grouped)
        .sheet(isPresented: $showingReview) {
            DemoReviewView(model: review, selection: library.selection, russian: russian)
        }
        .onChange(of: russian) { _ in load.revision += 1 }
        .task(id: load) {
            await library.refresh(port: load.useServer ? 4317 : nil, language: russian ? .ru : .en)
        }
        .frame(minWidth: 440, minHeight: 320)
    }

    @ViewBuilder
    private var serverControls: some View {
        Toggle(russian ? "Читать демо с 127.0.0.1:4317" : "Read demo from 127.0.0.1:4317",
               isOn: $load.useServer)
        if load.useServer {
            if case .loaded(let sp) = library.spotify, !sp.isEmpty,
               case .loaded(let yt) = library.youtube, !yt.isEmpty {
                Button(russian ? "Проверить совпадения…" : "Review matches…") { showingReview = true }
                    .keyboardShortcut(.defaultAction)
            }
            Button(russian ? "Обновить списки" : "Refresh playlists") { load.revision += 1 }
        }
    }

    @ViewBuilder
    private func playlistPicker(source: Bool) -> some View {
        let spotify = source == library.selection.spotifyFirst
        let service = spotify ? "Spotify" : "YouTube Music"
        let role = source ? (russian ? "Откуда" : "Source") : (russian ? "Куда" : "Destination")
        let label = "\(role) · \(service)"
        switch spotify ? library.spotify : library.youtube {
        case .loading:
            ProgressView(label)
        case .failed:
            LabeledContent(label) {
                Text(russian ? "Ошибка чтения" : "Could not load")
                Button(russian ? "Повторить" : "Retry") { load.revision += 1 }
            }
        case .loaded(let rows) where rows.isEmpty:
            LabeledContent(label, value: russian ? "Нет плейлистов" : "No playlists")
        case .loaded(let rows):
            Picker(label, selection: source ? $library.selection.sourceID : $library.selection.destinationID) {
                ForEach(rows) { playlist in
                    let unit = russian ? "треков" : "tracks"
                    Text("\(playlist.name) · \(playlist.count) \(unit)").tag(playlist.id)
                }
            }
            .pickerStyle(.menu)
        }
    }
}
