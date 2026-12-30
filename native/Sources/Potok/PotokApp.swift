import SwiftUI

#if POTOK_PREVIEW
@main
enum PreviewEntry {
    @MainActor static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        let pairing = args == ["--smoke-pairing"]
        guard pairing || args == ["--smoke-preview"] else {
            PreviewApp.main()
            return
        }
        setbuf(stdout, nil)
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.activate(ignoringOtherApps: true)
        Task { @MainActor in
            do {
                if pairing {
                    try await pairingSmoke()
                    print("Preview GUI pairing smoke completed")
                } else {
                    try await smoke()
                    print("Preview packaged smoke completed")
                }
                exit(0)
            } catch {
                print("Preview smoke failed: \(type(of: error))")
                exit(1)
            }
        }
        app.run()
        exit(1)
    }

    @MainActor private static func smoke() async throws {
        try await checkWindow("ru", .aqua)
        try await checkWindow("en", .darkAqua)
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let other = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {
            try? files.removeItem(at: root)
            try? files.removeItem(at: other)
        }
        let port = UInt16.random(in: 49152...65535)
        let owner = AccountProcess(port: port)
        let api = try await owner.start(testRoot: root)
        // No confirmation exists in this new profile. A status probe must never start a write.
        let probe = try JSONEncoder().encode(["id": UUID().uuidString.lowercased(), "targetId": "PL_fixture"])
        guard let pipe = api.ownerPipe else { throw AccountProcess.Failure.protocolError }
        let (_, code) = try await pipe(.status, probe)
        guard code == 409 else { throw AccountProcess.Failure.protocolError }
        print("Preview private continuation status rejected stale context")
        let challenge = try await owner.chrome(.start(String(repeating: "a", count: 32)))
        let pending = try await owner.chrome(.status)
        let cleared = try await owner.chrome(.disconnect)
        guard challenge.code?.hasPrefix("preview:http://127.0.0.1:\(port)#") == true,
              pending.code == challenge.code, cleared.code == nil, cleared.linked == nil
        else { throw AccountProcess.Failure.protocolError }
        print("Preview Chrome pairing controls passed")
        let csv = root.appendingPathComponent("fixture.csv")
        try Data("title,artist,position,unavailable\nА,X,7,0\nB,Y,3,1\nА,X,7,0".utf8).write(to: csv)
        let rows = try await owner.importCSV(csv)
        guard rows.map(\.position) == [7, 3, 7], rows.map(\.title) == ["А", "B", "А"],
              rows[1].unavailable, Set(rows.map(\.id)).count == 3 else { throw AccountProcess.Failure.protocolError }
        let exported = try await owner.exportCSV(importId: rows[0].importId, partial: rows[0].partial)
        try exported.write(to: csv, options: .atomic)
        let roundTrip = try await owner.importCSV(csv, expected: 3)
        guard roundTrip.map(\.position) == [7, 3, 7], roundTrip[1].unavailable,
              roundTrip.map(\.title) == rows.map(\.title), roundTrip.allSatisfy(\.partial)
        else { throw AccountProcess.Failure.protocolError }
        do {
            _ = try await owner.exportCSV(importId: rows[0].importId, partial: rows[0].partial)
            throw AccountProcess.Failure.protocolError
        } catch AccountProcess.Failure.unavailable {}
        let lines = (1...632).map { "\($0),Fixture,Artist,\($0 == 501 ? 1 : 0)" }
        try Data(("position,title,artist,unavailable\n" + lines.joined(separator: "\n")).utf8).write(to: csv)
        let full = try await owner.importCSV(csv, expected: 632)
        guard rows[0].partial, full.map(\.position) == Array(1...632), !full[0].partial,
              full[500].unavailable else { throw AccountProcess.Failure.protocolError }
        print("Local CSV import passed")
        let conflict = AccountProcess(port: port)
        do {
            _ = try await conflict.start(testRoot: other)
            try await conflict.stop()
            throw AccountConnection.Failure.invalidPort
        } catch is AccountProcess.Failure {}
        try await owner.resetProfile(confirmed: false)
        _ = try await api.status()
        try await owner.resetProfile(confirmed: true)
        let fresh = AccountProcess(port: port)
        let freshAPI = try await fresh.start(testRoot: root)
        let status = try await freshAPI.status()
        let history = try await fresh.history()
        guard history.entries.isEmpty, !history.incomplete else { throw AccountProcess.Failure.protocolError }
        let link = try await fresh.chrome(.status)
        guard link.code == nil, link.linked == nil, link.csvId == nil,
              files.fileExists(atPath: csv.path) else { throw AccountProcess.Failure.protocolError }
        try await fresh.stop()
        print("Preview reset and clean restart passed")
        guard status.accounts.spotify == nil, status.accounts.youtube == nil,
              !files.fileExists(atPath: root.appendingPathComponent("PotokNativeAccounts-v1/session.lock").path)
        else { throw AccountProcess.Failure.protocolError }
        print("Preview handshake, port conflict, status and shutdown passed")
    }

    @MainActor private static func pairingSmoke() async throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? files.removeItem(at: root) }
        let uiOwner = AccountProcess(port: UInt16.random(in: 49152...65535))
        let uiAPI = try await uiOwner.start(testRoot: root)
        try await checkWindow("ru", .aqua, panel: AccountPanel(api: uiAPI, owner: uiOwner))
    }

    // Exercise only this app's window. No screen capture or system accessibility permissions.
    @MainActor private static func checkWindow(_ language: String, _ appearance: NSAppearance.Name, panel supplied: AccountPanel? = nil) async throws {
        _ = NSApplication.shared
        let panel = supplied ?? AccountPanel()
        let host = NSHostingView(rootView: AccountScreen(panel: panel).environment(\.locale, Locale(identifier: language)))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 620),
                              styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: appearance)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        func find<T: NSView>(_ view: NSView, _ matches: (T) -> Bool) -> T? {
            if let item = view as? T, matches(item) { return item }
            for child in view.subviews {
                if let item = find(child, matches) { return item }
            }
            return nil
        }
        func waitFor(_ stage: String, _ ready: () -> Bool) async throws {
            for _ in 0..<100 {
                if ready() { return }
                try await Task.sleep(nanoseconds: 30_000_000)
            }
            FileHandle.standardError.write(Data("Preview window failed at \(stage)\n".utf8))
            throw AccountProcess.Failure.timeout
        }
        try await waitFor("layout") { host.bounds.width >= 800 }
        await Task.yield()
        host.layoutSubtreeIfNeeded()
        guard let image = host.bitmapImageRepForCachingDisplay(in: host.bounds) else {
            throw AccountProcess.Failure.protocolError
        }
        host.cacheDisplay(in: host.bounds, to: image)
        if let png = image.representation(using: .png, properties: [:]), ProcessInfo.processInfo.environment["POTOK_UI_CAPTURE"] == "1" {
            try png.write(to: URL(fileURLWithPath: "preview-\(language).png"), options: .withoutOverwriting)
        }
        // Drive the same presentation binding as the CSV button without global input.
        panel.showingCSV = true
        try await waitFor("CSV sheet and count focus") {
            guard let sheet = window.attachedSheet, let content = sheet.contentView,
                  let field = find(content, { (f: NSTextField) in f.isEditable }) else { return false }
            return sheet.makeFirstResponder(field) && field.currentEditor() != nil
        }
        panel.showingCSV = false
        try await waitFor("dismissal") { window.attachedSheet == nil }
        print("Preview window CSV presentation, keyboard focus and dismissal passed (\(language))")
        guard supplied != nil else { return }
        func target(_ name: String) -> SmokeMarker? {
            guard let view = (window.attachedSheet ?? window).contentView else { return nil }
            return find(view) { (m: SmokeMarker) in m.name == name && !m.visibleRect.isEmpty }
        }
        // Background probes can span an entire SwiftUI group. Never use their
        // coordinates for input. Address only a real button in our own window.
        func press(_ name: String, title: String) async throws {
            try await waitFor(name) { target(name)?.enabled == true && !panel.busy }
            guard let w = target(name)?.window, let content = w.contentView else {
                throw AccountProcess.Failure.unavailable
            }
            if let button = find(content, { (b: NSButton) in (b.title == title || b.accessibilityIdentifier() == "pairing." + name) && !b.visibleRect.isEmpty }) {
                guard button.isEnabled else { throw AccountProcess.Failure.unavailable }
                button.performClick(nil)
                print("Preview GUI NSButton.performClick: \(name)")
                return
            }
            // SwiftUI can expose a virtual accessibility button instead of NSButton.
            var stack: [NSObject] = [content]
            var visited = Set<ObjectIdentifier>()
            while let item = stack.popLast(), visited.count < 1500 {
                guard visited.insert(ObjectIdentifier(item)).inserted else { continue }
                if item.responds(to: NSSelectorFromString("accessibilityIdentifier")),
                   item.value(forKey: "accessibilityIdentifier") as? String == "pairing." + name,
                   (item as AnyObject).accessibilityPerformPress?() == true {
                    print("Preview GUI accessibility press: \(name)")
                    return
                }
                if let view = item as? NSView { stack.append(contentsOf: view.subviews) }
                if item.responds(to: NSSelectorFromString("accessibilityChildren")),
                   let children = item.value(forKey: "accessibilityChildren") as? [NSObject] {
                    stack.append(contentsOf: children)
                }
            }
            print("Preview GUI no actionable button: \(name), nodes: \(visited.count), key: \(w.isKeyWindow)")
            throw AccountProcess.Failure.unavailable
        }
        // Drive the actual sidebar control. SwiftUI owns its selection binding.
        guard let sidebar = find(host, { (table: NSTableView) in table.numberOfRows == 3 }) else {
            print("Preview GUI sidebar unavailable")
            throw AccountProcess.Failure.unavailable
        }
        window.makeKeyAndOrderFront(nil)
        sidebar.selectRowIndexes(IndexSet(integer: 2), byExtendingSelection: false)
        try await waitFor("accounts heading") { target("heading") != nil }
        print("Preview GUI sidebar opened Accounts")
        sidebar.selectRowIndexes(IndexSet(integer: 0), byExtendingSelection: false)
        try await waitFor("transfer content") { target("heading") == nil && target("chrome") != nil }
        try await Task.sleep(for: .milliseconds(350))
        try await press("chrome", title: "Привязка и импорт…")
        try await waitFor("disabled pairing button") { target("issue")?.enabled == false && !panel.busy }
        print("Preview GUI verified disabled pairing button")
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let id = "abcdefghijklmnopabcdefghijklmnop"
        guard let sheet = window.attachedSheet, let content = sheet.contentView,
              let field = find(content, { (f: NSTextField) in f.isEditable }),
              sheet.makeFirstResponder(field), let editor = field.currentEditor() as? NSTextView,
              board.setString(id + "\n", forType: .string), editor.readSelection(from: board, type: .string)
        else { throw AccountProcess.Failure.protocolError }
        print("Preview GUI pasted synthetic ID with LF via field editor")
        try await press("issue", title: "Получить код на 2 минуты")
        try await waitFor("code displayed") { target("issued") != nil && !panel.busy }
        let result = try await panel.chrome(.status)
        guard result.code?.hasPrefix("preview:http://127.0.0.1:") == true, result.linked == nil,
              (result.until ?? 0) > Date().timeIntervalSince1970 * 1000 else { throw AccountProcess.Failure.protocolError }
        print("Preview GUI confirmed code display and pending engine challenge")
        _ = try await panel.chrome(.disconnect)
        await panel.stop()

    }
}
private struct PreviewApp: App {
    var body: some Scene {
        Window("Potok Preview", id: "accounts") { AccountScreen() }
            .defaultSize(width: 900, height: 620)
            .commands { SidebarCommands() }
    }
}
#else
@main
struct PotokApp: App {
    #if DEBUG
    @NSApplicationDelegateAdaptor(DemoAppDelegate.self) private var delegate
    #endif
    var body: some Scene {
        Window("Potok", id: "playlists") {
            #if DEBUG
            if Bundle.main.bundleURL.pathExtension != "app",
               ProcessInfo.processInfo.environment["POTOK_NATIVE_ACCOUNTS"] == "1" {
                AccountScreen()
            } else if let controller = delegate.checkout {
                CheckoutSelection(controller: controller)
            } else {
                PlaylistSelection()
            }
            #else
            PlaylistSelection()
            #endif
        }
        .defaultSize(width: 560, height: 400)
        #if DEBUG
        Settings {
            if let controller = delegate.checkout {
                DemoSettings(controller: controller)
            } else {
                Text("Potok Demo")
            }
        }
        #endif
    }
}

#endif

#if DEBUG
@MainActor
private final class DemoAppDelegate: NSObject, NSApplicationDelegate {
    let checkout = (Bundle.main.bundleURL.pathExtension == "app"
        || ProcessInfo.processInfo.environment["POTOK_DEMO_CHECKOUT"] == "1") ? DemoController.checkout() : nil

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let checkout, !checkout.canStart else { return .terminateNow }
        checkout.stop()
        Task {
            while checkout.state == .starting || checkout.state == .stopping {
                try? await Task.sleep(for: .milliseconds(50))
            }
            sender.reply(toApplicationShouldTerminate: checkout.canStart)
        }
        return .terminateLater
    }
}

@MainActor
private struct CheckoutSelection: View {
    @ObservedObject var controller: DemoController
    private var locale: Locale { controller.locale }

    var body: some View {
        VStack(spacing: 0) {
            DemoControls(controller: controller, russian: locale.language.languageCode?.identifier == "ru")
                .padding()
            if controller.state == .ready, let port = controller.port {
                PlaylistSelection(port: Int(port), transport: controller.send).id(controller.session)
            }
        }
        .frame(minWidth: 440, minHeight: 300)
        .environment(\.locale, locale)
        .onDisappear { controller.stop() }
    }
}
#endif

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
    @StateObject private var review: DemoReviewModel
    private let managedPort: Int?
    private let transport: DemoAPI.Transport?

    init(port: Int? = nil, transport: DemoAPI.Transport? = nil) {
        managedPort = port
        self.transport = transport
        _review = StateObject(wrappedValue: DemoReviewModel(port: port ?? 4317, transport: transport))
    }
    @State private var showingReview = false
    @State private var showingHistory = false

    private var russian: Bool { locale.language.languageCode?.identifier == "ru" }

    var body: some View {
        Form {
            #if DEBUG
            if managedPort == nil && ProcessInfo.processInfo.environment["POTOK_DEMO_LIFECYCLE"] == "1" {
                DemoControls(controller: controller, russian: russian)
                    .onDisappear { controller.stop() }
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
                Text(russian ? "Демо без подключения к аккаунтам. Меняются только демо-плейлисты."
                             : "Only demo playlists can change. No accounts are used.")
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
        .sheet(isPresented: $showingHistory) {
            DemoHistory(port: managedPort ?? 4317, transport: transport, russian: russian, temporary: managedPort != nil)
        }
        .sheet(isPresented: $showingReview) {
            DemoReviewView(model: review, selection: library.selection, russian: russian)
        }
        .onChange(of: russian) { _ in load.revision += 1 }
        .task(id: load) {
            await library.refresh(port: managedPort ?? (load.useServer ? 4317 : nil),
                                  language: russian ? .ru : .en, transport: transport)
        }
        .frame(minWidth: 440, minHeight: 320)
    }

    @ViewBuilder
    private var serverControls: some View {
        if managedPort == nil {
            Toggle(russian ? "Читать демо с 127.0.0.1:4317" : "Read demo from 127.0.0.1:4317",
               isOn: $load.useServer)
        }
        if managedPort != nil || load.useServer {
            if case .loaded(let sp) = library.spotify, !sp.isEmpty,
               case .loaded(let yt) = library.youtube, !yt.isEmpty {
                Button(russian ? "Проверить совпадения…" : "Review matches…") { showingReview = true }
                    .keyboardShortcut(.defaultAction)
            }
            Button(russian ? "История переносов…" : "Transfer history…") { showingHistory = true }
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


// Non-interactive geometry probes for the packaged window smoke only.
extension View {
    @ViewBuilder func smokeTarget(_ name: String) -> some View {
        #if POTOK_PREVIEW
        if Array(CommandLine.arguments.dropFirst()) == ["--smoke-pairing"] {
            background(SmokeProbe(name: name).allowsHitTesting(false))
        } else { self }
        #else
        self
        #endif
    }
}

#if POTOK_PREVIEW
private final class SmokeMarker: NSView {
    var name = ""
    var enabled = false
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
private struct SmokeProbe: NSViewRepresentable {
    let name: String
    @Environment(\.isEnabled) var enabled
    func makeNSView(context: Context) -> SmokeMarker { SmokeMarker() }
    func updateNSView(_ view: SmokeMarker, context: Context) {
        view.name = name
        view.enabled = enabled
    }
}
#endif
