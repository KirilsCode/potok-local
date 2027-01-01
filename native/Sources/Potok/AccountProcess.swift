#if DEBUG || POTOK_PREVIEW
import Foundation
import Security

/// Never borrow an HTTP listener or the demo/Electron profile.
@MainActor
final class AccountProcess {
    enum Failure: Error { case unavailable, timeout, busy, protocolError }
    private struct Reply: Decodable { let status: Int, body: Data }
    private let child = Process()
    private let input = Pipe()
    private var line: String?
    private var waiting = false
    private var stopped = false
    private let port: UInt16

    init(port: UInt16) { self.port = port }

    func start(testRoot: URL? = nil) async throws -> AccountConnection {
        guard port != 0, !stopped, child.executableURL == nil else { throw Failure.unavailable }
        let files = FileManager.default
        #if POTOK_PREVIEW
        let app = Bundle.main.bundleURL.resolvingSymlinksInPath()
        let node = app.appendingPathComponent("Contents/Helpers/node")
        let script = app.appendingPathComponent("Contents/Resources/engine/server.mjs")
        guard app.pathExtension == "app", Bundle.main.bundleIdentifier == "app.potok.native.preview",
              node.resolvingSymlinksInPath().path == node.path, files.isExecutableFile(atPath: node.path),
              script.resolvingSymlinksInPath().path == script.path, files.isReadableFile(atPath: script.path)
        else { throw Failure.unavailable }
        let profile = "app.potok.native.preview"
        #else
        guard Bundle.main.bundleURL.pathExtension != "app" else { throw Failure.unavailable }
        let node = URL(fileURLWithPath: "/opt/homebrew/bin/node")
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../server.mjs").standardizedFileURL
        let profile = "app.potok.native.accounts"
        #endif
        let root = try testRoot ?? files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: true)
            .appendingPathComponent(profile)
        if !files.fileExists(atPath: root.path) {
            try files.createDirectory(at: root, withIntermediateDirectories: false,
                                      attributes: [.posixPermissions: 0o700])
        }
        let output = Pipe()
        child.executableURL = node
        child.arguments = [script.path, "--native-accounts", "--native-pipe"]
        child.environment = ["PATH": "", "PORT": String(port), "POTOK_NATIVE_ROOT": root.path]
        child.currentDirectoryURL = root
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        var key = Data(count: 32)
        defer { key.resetBytes(in: 0..<32) }
        guard key.withUnsafeMutableBytes({ bytes in
            SecRandomCopyBytes(kSecRandomDefault, 32, bytes.baseAddress!)
        }) == errSecSuccess else { throw Failure.unavailable }
        try child.run()
        Task { [weak self] in
            do {
                for try await value in output.fileHandleForReading.bytes.lines {
                    guard let self, !self.stopped, self.line == nil else { break }
                    self.line = value
                }
            } catch {}
            self?.stopped = true
        }
        do {
            try input.fileHandleForWriting.write(contentsOf: key)
            guard try await readLine() == "Поток · http://127.0.0.1:\(port)" else { throw Failure.protocolError }
            let api = try AccountConnection(port: port, transport: { [weak self] request in
                guard let self else { throw Failure.unavailable }
                return try await self.send(request)
            }, ownerPipe: { [weak self] action, body in
                var command = Data("continuation/\(action.rawValue)\t".utf8)
                guard let self, command.count + body.count < 320,
                      !body.contains(10), !body.contains(9) else { throw Failure.protocolError }
                command.append(body)
                return try await self.exchange(command)
            })
            _ = try await api.status()
            return api
        } catch {
            try? await stop()
            throw error
        }
    }

    private func readLine() async throws -> String {
        let deadline = ContinuousClock.now + .seconds(8)
        // Reset acknowledges and exits in one turn. Drain its final line before EOF.
        while line == nil && !stopped {
            guard ContinuousClock.now < deadline else { throw Failure.timeout }
            try await Task.sleep(for: .milliseconds(20))
        }
        guard let line else { throw Failure.unavailable }
        self.line = nil
        return line
    }

    private func send(_ request: URLRequest) async throws -> (Data, Int) {
        guard !waiting else { throw Failure.busy }
        guard !stopped, child.isRunning, let url = request.url else { throw Failure.unavailable }
        let path = url.path + (url.query.map { "?" + $0 } ?? "")
        let reads = ["/api/status", "/api/playlists?provider=spotify", "/api/playlists?provider=youtube"]
        let read = path.range(of: #"^/api/preview/[a-f0-9-]{36}\z"#, options: .regularExpression) != nil
            || reads.contains(path) || AccountConnection.validTrackPath(path)
        guard url.absoluteString == "http://127.0.0.1:\(port)" + path,
              read || path.range(of: #"^/api/(preview|preview/youtube-target|preview/csv-checkpoint|preview/[a-f0-9-]{36}/(review|search|preflight|apply|verify|stop|delta|csv-checkpoint)|config/spotify|(connect|disconnect)/(youtube|spotify))$"#,
                         options: .regularExpression) != nil,
              request.httpMethod == (read ? "GET" : "POST") else { throw Failure.unavailable }
        var command = Data(path.utf8)
        if path == "/api/config/spotify" || path == "/api/preview" || path.hasPrefix("/api/preview/") {
            // Include the tab and newline in the private delta command's 512-byte budget.
            let limit = path.hasSuffix("/delta") ? 510 - command.count : (path.hasPrefix("/api/preview") ? 280 : 96)
            guard let body = request.httpBody, body.count <= limit,
                  !body.contains(10), !body.contains(9) else { throw Failure.protocolError }
            command.append(9)
            command.append(body)
        }
        return try await exchange(command)
    }

    // Only two fields of an installed-app client cross the owner pipe.
    func configureGoogle(_ url: URL) async throws {
        struct Desktop: Decodable {
            struct Client: Codable { let client_id, client_secret: String }
            let installed: Client
        }
        guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw Failure.protocolError
        }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        guard var bytes = try handle.read(upToCount: 65537), bytes.count <= 65536 else {
            throw Failure.protocolError
        }
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        let client = try JSONDecoder().decode(Desktop.self, from: bytes).installed
        var command = Data("google-desktop\t".utf8)
        command.append(try JSONEncoder().encode(client))
        defer { command.resetBytes(in: 0..<command.count) }
        guard command.count < 320 else { throw Failure.protocolError }
        let (_, status) = try await exchange(command)
        if status == 409 { throw Failure.busy }
        guard status == 200 else { throw Failure.protocolError }
    }

    struct ChromePlaylist: Decodable {
        struct Track: Decodable {
            let id: String?
            let position, duration: Int
            let artist, title: String
            let unavailable: Bool
        }
        let id, name: String
        let importId: String?
        let total: Int
        let partial: Bool
        let tracks: [Track]
        let indexed: Bool?
    }

    struct Comparison: Decodable {
        struct Row: Decodable {
            let row, position: Int
            let title, artist, status: String
            let spotifyID, youtubeID: String?
            let candidate: ChromePlaylist.Track?
        }
        let source, sourceId, name, targetId: String
        let sourcePartial, partial: Bool
        let count, total: Int
        let rows: [Row]
    }

    struct ChromeLink: Decodable {
        let comparison: Comparison?
        let csvId: String?
        let csvCount: Int?
        let target: Bool?
        let playlist, youtube: ChromePlaylist?
        let issue: String?
        let linked, code: String?
        let until: Double?
    }

    static func chromeID(_ value: String) -> String? {
        let id = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard id.range(of: #"^[a-p]{32}\z"#, options: .regularExpression) != nil else { return nil }
        return id
    }

    enum ChromeAction { case status, start(String), target(String), importRows, youtubeRows, appendRows, cancelImport, disconnect }

    func chrome(_ action: ChromeAction) async throws -> ChromeLink {
        let command: String
        switch action {
        case .status: command = "chrome/status"
        case .target(let id):
            guard UUID(uuidString: id) != nil else { throw Failure.protocolError }
            command = "chrome/target\t" + id
        case .youtubeRows: command = "chrome/youtube"
        case .appendRows: command = "chrome/append"
        case .cancelImport: command = "chrome/cancel"
        case .importRows: command = "chrome/import"
        case .disconnect: command = "chrome/disconnect"
        case .start(let id):
            guard Self.chromeID(id) == id else { throw Failure.protocolError }
            command = "chrome/start\t" + id
        }
        let (body, status) = try await exchange(Data(command.utf8))
        guard status == 200 else { throw Failure.protocolError }
        return try JSONDecoder().decode(ChromeLink.self, from: body)
    }

    struct History: Decodable {
        struct Entry: Decodable, Identifiable {
            let id: UUID
            let at: Double
            let source, dest, targetId: String
            let successor: AccountConnection.Verification.Saved.Successor?
            let status: AccountConnection.Verification.Saved.Status
            let added: Int?
            let already, skipped, unverified, notSent: Int
        }
        let sync: AccountConnection.CSVSync.Receipt?
        let entries: [Entry]
        let incomplete: Bool
    }

    func history() async throws -> History {
        let (body, status) = try await exchange(Data("history".utf8))
        if status == 409 { throw Failure.busy }
        guard status == 200 else { throw Failure.protocolError }
        return try JSONDecoder().decode(History.self, from: body)
    }

    struct CSVRow: Decodable, Identifiable {
        let importId: String
        let partial: Bool
        let row, position: Int
        let title, artist: String
        let ids: [String: String]
        let unavailable: Bool
        var id: Int { row }
    }

    func importApple(_ link: String) async throws -> [CSVRow] {
        guard var url = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https", url.host == "music.apple.com", url.user == nil, url.password == nil
        else { throw Failure.protocolError }
        url.query = nil
        url.fragment = nil
        guard let address = url.string, address.utf8.count <= 313,
              address.rangeOfCharacter(from: .controlCharacters) == nil else { throw Failure.protocolError }
        let (body, status) = try await exchange(Data("apple\t\(address)".utf8))
        guard status == 200 else { throw Failure.protocolError }
        return try JSONDecoder().decode([CSVRow].self, from: body)
    }

    func exportCSV(importId: String, partial: Bool) async throws -> Data {
        struct Export: Decodable { let csv: String; let partial: Bool }
        guard UUID(uuidString: importId) != nil else { throw Failure.protocolError }
        let (body, status) = try await exchange(Data("export-csv\t\(importId)".utf8))
        guard status == 200 else { throw Failure.unavailable }
        let result = try JSONDecoder().decode(Export.self, from: body)
        guard result.partial == partial, !result.csv.isEmpty else { throw Failure.protocolError }
        return Data(result.csv.utf8)
    }

    func importCSV(_ file: URL, expected: Int? = nil) async throws -> [CSVRow] {
        guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw Failure.unavailable
        }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        guard let data = try handle.read(upToCount: 262145), data.count <= 262144 else {
            throw Failure.protocolError
        }
        let prefix = expected.map { "\($0):" } ?? ""
        let (body, status) = try await exchange(Data("csv\t\(prefix)".utf8) + data.base64EncodedData())
        guard status == 200 else { throw Failure.protocolError }
        return try JSONDecoder().decode([CSVRow].self, from: body)
    }

    private func exchange(_ payload: Data) async throws -> (Data, Int) {
        guard !waiting, !stopped, child.isRunning else { throw Failure.unavailable }
        var command = payload
        waiting = true
        defer { waiting = false }
        do {
            command.append(10)
            try input.fileHandleForWriting.write(contentsOf: command)
            let reply = try JSONDecoder().decode(Reply.self, from: Data((try await readLine()).utf8))
            return (reply.body, reply.status)
        } catch {
            try? await stop()
            throw error
        }
    }

    func resetProfile(confirmed: Bool) async throws {
        guard confirmed else { return }
        guard !waiting else { throw Failure.busy }
        let (_, status) = try await exchange(Data("reset-profile\tconfirm".utf8))
        if status == 409 { throw Failure.busy }
        try await stop()
        guard status == 200, child.terminationStatus == 0 else { throw Failure.protocolError }
    }

    func stop() async throws {
        stopped = true
        line = nil
        try? input.fileHandleForWriting.close()
        for _ in 0..<150 where child.isRunning {
            try await Task.sleep(for: .milliseconds(20))
        }
        if child.isRunning { throw Failure.timeout }
    }

    deinit { try? input.fileHandleForWriting.close() }
}
#endif
