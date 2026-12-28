import Foundation

struct DemoAPI {
    enum Provider: String { case spotify, youtube }
    enum Language { case ru, en }

    struct Status: Decodable {
        struct Account: Decodable { let name: String }
        struct Accounts: Decodable {
            let spotify: Account
            let youtube: Account
        }
        let version: String
        let accounts: Accounts
    }

    struct Playlist: Decodable, Identifiable {
        let id: String
        let name: String
        let count: Int
    }

    enum Failure: Error, Equatable {
        case invalidPort, invalidResponse
        case badRequest(String?), forbidden(String?), http(Int)
        case connection(URLError.Code)
    }

    typealias Transport = (URLRequest) async throws -> (Data, Int)
    private let port: Int
    private let transport: Transport

    init(port: Int, transport: Transport? = nil) throws {
        guard (1...65535).contains(port) else { throw Failure.invalidPort }
        self.port = port
        self.transport = transport ?? Self.send
    }

    func status(language: Language = .ru) async throws -> Status {
        try await get(provider: nil, language: language)
    }

    func playlists(_ provider: Provider, language: Language = .ru) async throws -> [Playlist] {
        try await get(provider: provider, language: language)
    }

    private struct ErrorBody: Decodable { let error: String }

    private func get<T: Decodable>(provider: Provider?, language: Language) async throws -> T {
        let route = provider.map { "playlists?provider=\($0.rawValue)&" } ?? "status?"
        let query = language == .en ? "demo=1&lang=en" : "demo=1"
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/\(route)\(query)") else {
            throw Failure.invalidPort
        }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "GET"
        let data: Data
        let code: Int
        do {
            (data, code) = try await transport(request)
        } catch let error as URLError {
            if error.code == .cancelled { throw CancellationError() }
            throw Failure.connection(error.code)
        }
        let decoder = JSONDecoder()
        if code == 400 || code == 403 {
            let message = try? decoder.decode(ErrorBody.self, from: data).error
            throw code == 400 ? Failure.badRequest(message) : Failure.forbidden(message)
        }
        guard code == 200 else { throw Failure.http(code) }
        guard let result = try? decoder.decode(T.self, from: data) else { throw Failure.invalidResponse }
        return result
    }

    private static func send(_ request: URLRequest) async throws -> (Data, Int) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request, delegate: NoRedirects())
        guard let http = response as? HTTPURLResponse else { throw Failure.invalidResponse }
        return (data, http.statusCode)
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
