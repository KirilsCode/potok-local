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
        case invalidPort, invalidResponse, invalidDecision, conflict(String?)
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
        return try await request(route, language: language)
    }

    func preview(source: Provider, sourceId: String, dest: Provider, targetId: String) async throws -> DemoDraft {
        let body = ["source": source.rawValue, "sourceId": sourceId,
                    "dest": dest.rawValue, "targetId": targetId]
        return try await request("drafts?", body: JSONEncoder().encode(body), expected: 202)
    }

    struct Recent: Decodable, Identifiable {
        let id: UUID
        let name: String
        let status: String
        let createdAt: Double
    }

    func history() async throws -> [Recent] {
        let drafts: [Recent] = try await request("drafts?")
        return drafts.filter { ["done", "partial"].contains($0.status) }
    }

    func snapshot(_ id: UUID) async throws -> DemoDraft {
        let draft: DemoDraft = try await request("drafts/\(id.uuidString.lowercased())?")
        guard draft.id == id else { throw Failure.invalidResponse }
        return draft
    }

    func search(_ draft: DemoDraft, at index: Int, query: String) async throws -> [DemoDraft.Track] {
        struct Search: Encodable { let index: Int; let query: String }
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard draft.rows?.indices.contains(index) == true, (1...500).contains(text.utf16.count)
        else { throw Failure.invalidDecision }
        return try await request("drafts/\(draft.id.uuidString.lowercased())/search?",
                                 body: JSONEncoder().encode(Search(index: index, query: text)))
    }

    enum DraftAction: String, Identifiable {
        case stop, resume, verify, retry
        var id: String { rawValue }
    }

    func control(_ action: DraftAction, draft: DemoDraft) async throws -> DemoDraft {
        let body: Data
        switch action {
        case .stop:
            guard ["preparing", "applying"].contains(draft.status) else { throw Failure.invalidDecision }
            body = Data("{}".utf8)
        case .resume:
            guard draft.status == "paused", draft.canResume == true else { throw Failure.invalidDecision }
            body = try JSONEncoder().encode(["choices": draft.decisions])
        case .verify, .retry:
            guard draft.status == "partial", !draft.unverified.isEmpty else { throw Failure.invalidDecision }
            body = action == .verify ? Data("{}".utf8) : try JSONEncoder().encode(["retry": draft.unverified])
        }
        let name = action == .retry ? "apply" : action.rawValue
        let result: DemoDraft = try await request("drafts/\(draft.id.uuidString.lowercased())/\(name)?",
                                                 body: body, expected: 202)
        guard result.id == draft.id, result.targetId == draft.targetId else { throw Failure.invalidResponse }
        return result
    }

    func apply(_ draft: DemoDraft) async throws -> DemoDraft {
        guard draft.status == "ready", draft.selectedCount > 0 else { throw Failure.invalidDecision }
        let body = try JSONEncoder().encode(["choices": draft.decisions])
        let result: DemoDraft = try await request("drafts/\(draft.id.uuidString.lowercased())/apply?",
                                                 body: body, expected: 202)
        guard result.id == draft.id else { throw Failure.invalidResponse }
        return result
    }

    private struct Receipt: Decodable { let sequence: Int }

    func decide(_ draft: DemoDraft, at index: Int, optionID: String?) async throws -> DemoDraft.Review {
        let next = try draft.deciding(at: index, optionID: optionID)
        let receipt: Receipt = try await request("drafts/\(draft.id.uuidString.lowercased())/review?",
                                                 body: JSONEncoder().encode(next))
        guard receipt.sequence == next.sequence else { throw Failure.invalidResponse }
        return next
    }

    private func request<T: Decodable>(_ route: String, language: Language = .ru,
                                       body: Data? = nil, expected: Int = 200) async throws -> T {
        let query = language == .en ? "demo=1&lang=en" : "demo=1"
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/\(route)\(query)") else {
            throw Failure.invalidPort
        }
        var request = URLRequest(url: url, timeoutInterval: 5)
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        } else {
            request.httpMethod = "GET"
        }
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
        if code == 409 { throw Failure.conflict(try? decoder.decode(ErrorBody.self, from: data).error) }
        guard code == expected else { throw Failure.http(code) }
        guard let result = try? decoder.decode(T.self, from: data) else { throw Failure.invalidResponse }
        return result
    }

    static func send(_ request: URLRequest) async throws -> (Data, Int) {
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
