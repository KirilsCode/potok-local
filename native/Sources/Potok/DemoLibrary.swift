import SwiftUI

@MainActor
final class DemoLibrary: ObservableObject {
    enum Menu {
        case loading
        case loaded([DemoAPI.Playlist])
        case failed
    }

    @Published var selection = DemoSelection()
    @Published private(set) var spotify: Menu = .loading
    @Published private(set) var youtube: Menu = .loading

    func refresh(port: Int?, language: DemoAPI.Language, transport: DemoAPI.Transport? = nil) async {
        spotify = .loading
        youtube = .loading
        for provider in [DemoAPI.Provider.spotify, .youtube] {
            do {
                try Task.checkCancellation()
                let rows: [DemoAPI.Playlist]
                if let port {
                    let api = try DemoAPI(port: port, transport: transport)
                    rows = try await api.playlists(provider, language: language)
                } else {
                    let fixtures = provider == .spotify ? DemoPlaylist.spotify : DemoPlaylist.youtube
                    rows = fixtures.map {
                        DemoAPI.Playlist(id: $0.id, name: language == .ru ? $0.ru : $0.en, count: $0.count)
                    }
                }
                try Task.checkCancellation()
                let key = (provider == .spotify) == selection.spotifyFirst
                    ? \DemoSelection.sourceID : \DemoSelection.destinationID
                if let first = rows.first, !rows.contains(where: { $0.id == selection[keyPath: key] }) {
                    selection[keyPath: key] = first.id
                }
                set(.loaded(rows), for: provider)
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                set(.failed, for: provider)
            }
        }
    }

    private func set(_ menu: Menu, for provider: DemoAPI.Provider) {
        if provider == .spotify { spotify = menu } else { youtube = menu }
    }
}
