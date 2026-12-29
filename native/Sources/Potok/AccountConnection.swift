import AppKit
import Foundation

// Only an authenticated production session may supply this transport.
// No default URLSession, demo fallback or discovery of an existing listener.
@MainActor
struct AccountConnection {
    enum Service: String { case spotify, youtube }
    enum Failure: Error, Equatable {
        case premiumUnverified, invalidPort, offline, forbidden, busy, http(Int), malformed, unsafeDestination, browserUnavailable
    }
    struct Status: Decodable {
        struct Configuration: Decodable { let spotify: Bool, youtube: Bool }
        struct Account: Decodable { let name: String, kind: String? }
        struct Accounts: Decodable { let spotify: Account?, youtube: Account? }
        let configured: Configuration
        let accounts: Accounts
        let youtubeApiConnected: Bool
        let spotifyBrowserOnline: Bool
    }

    typealias Transport = (URLRequest) async throws -> (Data, Int)
    private let origin: String
    private let transport: Transport
    private let open: (URL) -> Bool

    init(port: UInt16, transport: @escaping Transport,
         open: @escaping (URL) -> Bool = { NSWorkspace.shared.open($0) }) throws {
        guard port > 0 else { throw Failure.invalidPort }
        origin = "http://127.0.0.1:\(port)"
        self.transport = transport
        self.open = open
    }

    struct Playlist: Decodable, Identifiable {
        let id: String
        let name: String
        let count: Int?
    }

    func playlists(_ service: Service) async throws -> [Playlist] {
        try await request("playlists?provider=\(service.rawValue)")
    }

    struct Track: Decodable, Identifiable {
        let position: Int
        let title: String
        let artist: String
        let unavailable: Bool
        var id: Int { position }
    }

    static func validTrackPath(_ path: String) -> Bool {
        path.range(of: #"^/api/tracks\?provider=(spotify&id=[A-Za-z0-9]{22}|youtube&id=[A-Za-z0-9_-]{2,100})\z"#,
                   options: .regularExpression) != nil
    }

    func tracks(_ service: Service, playlist: Playlist) async throws -> [Track] {
        let path = "tracks?provider=\(service.rawValue)&id=\(playlist.id)"
        guard Self.validTrackPath("/api/" + path) else { throw Failure.malformed }
        let tracks: [Track] = try await request(path)
        guard tracks.enumerated().allSatisfy({ $0.element.position == $0.offset + 1 }) else {
            throw Failure.malformed
        }
        return tracks
    }

    func status() async throws -> Status { try await request("status") }

    // Caller must confirm removal of local access, pairs and drafts first.
    func disconnect(_ service: Service) async throws {
        struct Receipt: Decodable { let ok: Bool }
        let receipt: Receipt = try await request("disconnect/\(service.rawValue)", post: true)
        guard receipt.ok else { throw Failure.malformed }
    }

    // Call only from an explicit user action. Browser launch does not indicate account access.
    func beginAuthorization(_ service: Service) async throws {
        struct Link: Decodable { let url: String }
        let link: Link = try await request("connect/\(service.rawValue)", post: true)
        let endpoint = service == .spotify ? "https://accounts.spotify.com/authorize"
            : "https://accounts.google.com/o/oauth2/v2/auth"
        guard link.url.hasPrefix(endpoint + "?"), let parts = URLComponents(string: link.url),
              parts.fragment == nil, let items = parts.queryItems, let url = parts.url else {
            throw Failure.unsafeDestination
        }
        let allowed = ["client_id", "response_type", "scope", "redirect_uri", "state",
                       "code_challenge_method", "code_challenge"] +
            (service == .spotify ? ["show_dialog"] : ["access_type", "prompt"])
        var fields = [String: String]()
        for item in items {
            guard allowed.contains(item.name), fields[item.name] == nil, let value = item.value, !value.isEmpty else {
                throw Failure.unsafeDestination
            }
            fields[item.name] = value
        }
        guard fields["redirect_uri"] == "\(origin)/auth/\(service.rawValue)/callback",
              fields["response_type"] == "code", fields["code_challenge_method"] == "S256",
              fields["client_id"] != nil, fields["state"] != nil, fields["code_challenge"] != nil else {
            throw Failure.unsafeDestination
        }
        try Task.checkCancellation()
        guard open(url) else { throw Failure.browserUnavailable }
    }

    static func validClientID(_ value: String) -> Bool {
        value.utf8.count == 32 && value.range(of: #"^[A-Za-z0-9]{32}$"#, options: .regularExpression) != nil
    }

    func configureSpotify(_ value: String, replacing: Bool) async throws {
        guard Self.validClientID(value) else { throw Failure.malformed }
        struct Config: Encodable { let clientId: String, confirmReplace: Bool }
        struct Receipt: Decodable { let ok: Bool }
        let data = try JSONEncoder().encode(Config(clientId: value, confirmReplace: replacing))
        let receipt: Receipt = try await request("config/spotify", post: true, body: data)
        guard receipt.ok else { throw Failure.malformed }
    }

    private struct Reason: Decodable { let error: String }

    private func request<T: Decodable>(_ path: String, post: Bool = false, body: Data? = nil) async throws -> T {
        guard let url = URL(string: "\(origin)/api/\(path)") else { throw Failure.malformed }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.httpShouldHandleCookies = false
        if post {
            req.httpMethod = "POST"
            req.setValue(origin, forHTTPHeaderField: "Origin")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body ?? Data("{}".utf8)
        }
        let result: (Data, Int)
        do { result = try await transport(req) }
        catch { throw Failure.offline }
        switch result.1 {
        case 200: break
        case 403:
            if path == "playlists?provider=spotify" || path.hasPrefix("tracks?provider=spotify&"),
               let reason = try? JSONDecoder().decode(Reason.self, from: result.0),
               reason.error == "Spotify Premium не подтверждён." { throw Failure.premiumUnverified }
            throw Failure.forbidden
        case 409: throw Failure.busy
        default: throw Failure.http(result.1)
        }
        guard let value = try? JSONDecoder().decode(T.self, from: result.0) else { throw Failure.malformed }
        return value
    }
}
