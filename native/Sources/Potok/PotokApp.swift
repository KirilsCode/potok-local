import SwiftUI

@main
struct PotokApp: App {
    var body: some Scene {
        Window("Potok", id: "playlists") {
            VStack(spacing: 12) {
                Image(systemName: "music.note.list")
                    .font(.largeTitle)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                Text("Демо-плейлисты")
                    .font(.title2.bold())
                Text("Движок пока не подключён.")
                    .foregroundStyle(.secondary)
            }
            .padding(32)
            .frame(minWidth: 420, minHeight: 280)
        }
        .defaultSize(width: 640, height: 420)
    }
}
