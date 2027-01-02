import Combine
import AppKit
import Foundation

// Only an authenticated production session may supply this transport.
// No default URLSession, demo fallback or discovery of an existing listener.
@MainActor
struct AccountConnection {
    enum Service: String { case spotify, youtube }
    enum Failure: Error, Equatable {
        case retryAfter(Int), premiumUnverified, invalidPort, offline, forbidden, busy, http(Int), malformed, unsafeDestination, browserUnavailable
    }
    struct Status: Decodable {
        struct Configuration: Decodable { let spotify: Bool, youtube: Bool }
        struct Account: Decodable { let name: String, kind: String? }
        struct Accounts: Decodable { let spotify: Account?, youtube: Account? }
        let configured: Configuration
        let accounts: Accounts
        let googleIssue: String?
        let youtubeApiConnected: Bool
        let spotifyBrowserOnline: Bool
    }

    typealias Transport = (URLRequest) async throws -> (Data, Int)
    enum ContinuationAction: String { case prepare, confirm, status, stop }
    typealias OwnerPipe = (ContinuationAction, Data) async throws -> (Data, Int)
    let ownerPipe: OwnerPipe?
    private let origin: String
    private let transport: Transport
    private let open: (URL) -> Bool

    init(port: UInt16, transport: @escaping Transport, ownerPipe: OwnerPipe? = nil,
         open: @escaping (URL) -> Bool = { NSWorkspace.shared.open($0) }) throws {
        guard port > 0 else { throw Failure.invalidPort }
        origin = "http://127.0.0.1:\(port)"
        self.ownerPipe = ownerPipe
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

    struct TargetTicket: Decodable {
        let ticket: UUID
        let name, channel: String
    }

    func prepareTarget(_ name: String) async throws -> TargetTicket {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = try JSONEncoder().encode(["name": title])
        guard !title.isEmpty, title.unicodeScalars.count <= 150, body.count <= 280 else { throw Failure.malformed }
        let plan: TargetTicket = try await request("preview/youtube-target", post: true, body: body)
        guard plan.name == title, !plan.channel.isEmpty else { throw Failure.malformed }
        return plan
    }

    func createTarget(_ plan: TargetTicket) async throws -> Playlist {
        let body = try JSONSerialization.data(withJSONObject: [
            "ticket": plan.ticket.uuidString.lowercased(), "confirmed": true
        ])
        let item: Playlist = try await request("preview/youtube-target", post: true, body: body)
        guard Self.validTrackPath("/api/tracks?provider=youtube&id=" + item.id) else { throw Failure.malformed }
        return item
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

    struct LocalSource: Identifiable {
        let kind, id: String
        let dest: Service
        let partial: Bool
    }

    struct Preview: Decodable {
        struct MatchingProgress: Decodable {
            let phase: String
            let done, total, etaSeconds: Int?
        }
        let progress: MatchingProgress?
        var matchingETA: Int? {
            guard status == "preparing", progress?.phase == "matching", let total, processed >= 5,
                  processed < total, progress?.done == processed, progress?.total == total,
                  let seconds = progress?.etaSeconds, seconds > 0 else { return nil }
            return seconds
        }
        let importPartial: Bool?
        let id: UUID
        let source, dest, sourceId, targetId, status: String
        let processed: Int
        let total, sourceExpected, sourceReceived, targetExpected, targetReceived: Int?
        let rows: [DemoDraft.Row]?
        let revision: Int?
        let review: DemoDraft.Review?
        struct Transfer: Decodable {
            enum Phase: String, Decodable { case validating, applying, done, partial, failed, unverified }
            let status: Phase
            let code, retryAfter, added: Int?
            let missing, unverified: [String]?
            var active: Bool { status == .validating || status == .applying }
        }
        struct Progress: Decodable { let attempted, responded: Int }
        let transfer: Transfer?
        let stopRequested: Bool?
        let writeProgress: Progress?

        var supportedDirection: Bool {
            (source == "spotify" && dest == "youtube") || (source == "youtube" && dest == "spotify") ||
                (["chrome", "csv"].contains(source) && dest == "youtube" && importPartial == false &&
                 sourceExpected == total && total != nil)
        }

        var selectedIDs: [String]? {
            guard supportedDirection, status == "ready", transfer == nil,
                  let revision, review?.sequence == revision, let rows else { return nil }
            var ids: [String] = []
            for row in rows {
                guard let position = row.position, let decision = decision(at: position) else { return nil }
                if case .selected(let id) = decision {
                    guard row.source.unavailable != true,
                          row.options.contains(where: { $0.id == id && $0.unavailable != true }) else { return nil }
                    ids.append(id)
                }
            }
            return ids.isEmpty ? nil : ids
        }

        enum Decision: Equatable { case selected(String), skipped }
        func decision(at position: Int) -> Decision? {
            guard let review, let choice = review.choices[String(position - 1)] else { return nil }
            return choice.map(Decision.selected) ?? .skipped
        }
    }

    func preview(source: Service, spotify: String, youtube: String, id: UUID? = nil) async throws -> Preview {
        guard Self.validTrackPath("/api/tracks?provider=spotify&id=" + spotify),
              Self.validTrackPath("/api/tracks?provider=youtube&id=" + youtube) else { throw Failure.malformed }
        let dest: Service = source == .spotify ? .youtube : .spotify
        let selection = ["source": source.rawValue, "dest": dest.rawValue,
                         "sourceId": source == .spotify ? spotify : youtube,
                         "targetId": source == .spotify ? youtube : spotify]
        return try await snapshot(selection, id)
    }

    func preview(imported: LocalSource, target: String, id: UUID?, resumeId: String? = nil, restoreSkips: String? = nil) async throws -> Preview {
        guard ["chrome", "csv"].contains(imported.kind), UUID(uuidString: imported.id) != nil,
              Self.validTrackPath("/api/tracks?provider=" + imported.dest.rawValue + "&id=" + target)
        else { throw Failure.malformed }
        var selection = ["source": imported.kind, "sourceId": imported.id,
                         "dest": imported.dest.rawValue, "targetId": target]
        if id == nil {
            selection["resumeId"] = resumeId
            selection["restoreSkips"] = restoreSkips
        }
        return try await snapshot(selection, id)
    }

    struct CSVSkipOffer: Decodable { let count: Int; let ticket: String }

    func csvSkipPreflight(_ source: LocalSource, target: String) async throws -> CSVSkipOffer {
        guard source.kind == "csv", source.dest == .youtube, !source.partial,
              UUID(uuidString: source.id) != nil,
              Self.validTrackPath("/api/tracks?provider=youtube&id=" + target) else { throw Failure.malformed }
        let body = try JSONSerialization.data(withJSONObject: ["sourceId":source.id, "targetId":target])
        let result: CSVSkipOffer = try await request("preview/csv-checkpoint", post:true, body:body)
        guard result.count >= 0 && result.count <= 10000,
              result.ticket.range(of: #"^[a-f0-9]{64}\z"#, options:.regularExpression) != nil else { throw Failure.malformed }
        return result
    }

    private func snapshot(_ selection: [String: String], _ id: UUID?) async throws -> Preview {
        let draft: Preview
        if let id {
            draft = try await request("preview/" + id.uuidString.lowercased())
            guard draft.id == id else { throw Failure.malformed }
        } else {
            draft = try await request("preview", post: true, body: JSONEncoder().encode(selection))
        }
        guard draft.source == selection["source"], draft.dest == selection["dest"],
              draft.sourceId == selection["sourceId"], draft.targetId == selection["targetId"],
              ["preparing", "partial", "ready", "applying", "done"].contains(draft.status) else { throw Failure.malformed }
        if draft.status == "ready" || draft.transfer != nil {
            guard let rows = draft.rows, rows.count == draft.total, rows.count == draft.processed,
                  rows.enumerated().allSatisfy({ $0.element.position == $0.offset + 1 }) else { throw Failure.malformed }
        }
        return draft
    }

    private func refresh(_ draft: Preview) async throws -> Preview {
        try await snapshot(["source": draft.source, "sourceId": draft.sourceId,
                            "dest": draft.dest, "targetId": draft.targetId], draft.id)
    }

    #if DEBUG || POTOK_PREVIEW
    struct Delta: Decodable {
        enum Outcome: String, Decodable, CaseIterable {
            case existing, new, repeated, unknown, skipped

            func label(_ ru: Bool) -> String {
                switch self {
                case .existing: return ru ? "Уже есть" : "Existing"
                case .new: return ru ? "Новые" : "New"
                case .repeated: return ru ? "Повторы" : "Duplicates"
                case .unknown: return ru ? "Проверить" : "Unknown"
                case .skipped: return ru ? "Пропущено" : "Skipped"
                }
            }
        }
        let readOnly: Bool
        let total: Int
        let states: [Outcome]

        struct Export: Encodable {
            struct Row: Encodable {
                let position: Int
                let title, artist, status: String
                let spotifyID: String?
            }
            let readOnly = true
            let source = "csv"
            let destination = "youtube"
            let targetId: String
            let rows: [Row]
        }

        func report(target: String, rows: [AccountProcess.CSVRow]) -> Export {
            Export(targetId: target, rows: zip(rows, states).map { track, outcome in
                Export.Row(position: track.position, title: track.title, artist: track.artist,
                           status: outcome.rawValue, spotifyID: track.ids["spotify"])
            })
        }

        func summary(_ ru: Bool) -> String {
            Outcome.allCases.map { item in
                item.label(ru) + " " + String(states.filter { $0 == item }.count)
            }.joined(separator: " · ")
        }
    }

    private func deltaResponse<T: Decodable>(_ draft: Preview, rows: [AccountProcess.CSVRow],
                                             missingOnly: Bool, prepare: Bool = false) async throws -> T {
        guard draft.source == "csv", draft.dest == "youtube", draft.importPartial == false,
              draft.status == "ready", draft.transfer == nil, let revision = draft.revision,
              let source = rows.first?.importId, source != draft.sourceId,
              rows.enumerated().allSatisfy({ !$0.element.partial && $0.element.importId == source &&
                  $0.element.position == $0.offset + 1 }) else { throw Failure.malformed }
        var input: [String: Any] = ["sourceId": source, "targetId": draft.targetId, "revision": revision]
        if prepare { input["syncAction"] = "prepare" }
        if missingOnly { input["missingOnly"] = true }
        return try await request("preview/" + draft.id.uuidString.lowercased() + "/delta",
                                 post: true, body: JSONSerialization.data(withJSONObject: input))
    }

    private struct MissingDelta: Decodable {
        struct Item: Decodable { let position: Int; let id: String }
        struct Row: Decodable { let position: Int; let reason: String }
        let readOnly: Bool
        let total, revision: Int
        let sourceId, targetId: String
        let confirmation: String?
        let expires: Double?
        let missing: [Item]
        let rows: [Row]
    }

    func missingPlan(_ draft: Preview, rows: [AccountProcess.CSVRow]) async throws -> [Int: String] {
        let plan: MissingDelta = try await deltaResponse(draft, rows: rows, missingOnly: true)
        return try checkedMissing(plan, draft, rows)
    }

    private func checkedMissing(_ plan: MissingDelta, _ draft: Preview, _ rows: [AccountProcess.CSVRow]) throws -> [Int: String] {
        let ids = plan.missing.map(\.id)
        guard plan.readOnly, plan.sourceId == rows.first?.importId, plan.targetId == draft.targetId,
              plan.revision == draft.revision, plan.total == rows.count, plan.rows.count == rows.count,
              plan.rows.enumerated().allSatisfy({ $0.element.position == $0.offset + 1 }),
              plan.rows.filter({ $0.reason == "missing" }).map(\.position) == plan.missing.map(\.position),
              Set(ids).count == ids.count,
              ids.allSatisfy({ $0.range(of: #"^[a-zA-Z0-9_-]{11}\z"#, options: .regularExpression) != nil })
        else { throw Failure.malformed }
        return Dictionary(uniqueKeysWithValues: plan.missing.map { ($0.position, $0.id) })
    }

    func delta(_ draft: Preview, rows: [AccountProcess.CSVRow]) async throws -> Delta {
        let plan: Delta = try await deltaResponse(draft, rows: rows, missingOnly: false)
        guard plan.readOnly, plan.total == rows.count, plan.states.count == rows.count else { throw Failure.malformed }
        return plan
    }

    #endif

    func searchImport(_ draft: Preview, position: Int, query: String) async throws -> (Preview, [String]) {
        struct Results: Decodable { let ids: [String] }
        guard draft.importPartial != nil, draft.status == "ready", let revision = draft.revision,
              query.utf8.count <= 180, draft.rows?.contains(where: { $0.position == position }) == true
        else { throw Failure.malformed }
        let body = try JSONSerialization.data(withJSONObject: [
            "position": position, "revision": revision, "query": query
        ] as [String: Any], options: .withoutEscapingSlashes)
        guard body.count <= 280 else { throw Failure.malformed }
        let result: Results = try await request("preview/" + draft.id.uuidString.lowercased() + "/search",
                                                post: true, body: body)
        return (try await refresh(draft), result.ids)
    }

    func csvCheckpoint(_ draft: Preview, restore: Bool) async throws -> (Preview, Int) {
        struct Receipt: Decodable { let skipped, revision: Int }
        guard draft.source == "csv", draft.dest == "youtube", draft.importPartial == false,
              draft.status == "ready", draft.transfer == nil, let revision = draft.revision else { throw Failure.malformed }
        let body = try JSONSerialization.data(withJSONObject: ["action":restore ? "restore" : "save", "revision":revision] as [String:Any])
        let receipt: Receipt = try await request("preview/" + draft.id.uuidString.lowercased() + "/csv-checkpoint", post:true, body:body)
        let current = try await refresh(draft)
        guard current.revision == receipt.revision else { throw Failure.malformed }
        return (current, receipt.skipped)
    }

    func decide(_ draft: Preview, position: Int, candidateID: String?) async throws -> (Preview, Bool) {
        struct Receipt: Decodable { let revision: Int }
        guard draft.transfer == nil, draft.status == "ready", let revision = draft.revision,
              draft.supportedDirection || draft.importPartial != nil,
              let row = draft.rows?.first(where: { $0.position == position }),
              candidateID == nil || row.options.contains(where: { $0.id == candidateID && $0.unavailable != true })
        else { throw Failure.malformed }
        let payload: [String: Any] = ["revision": revision, "position": position,
                                     "candidateId": (candidateID as Any?) ?? NSNull()]
        let receipt: Receipt?
        do {
            receipt = try await request("preview/" + draft.id.uuidString.lowercased() + "/review",
                                        post: true, body: JSONSerialization.data(withJSONObject: payload))
        } catch Failure.busy {
            receipt = nil // Conflict: read the winning snapshot, never replay a decision.
        }
        let current = try await refresh(draft)
        guard current.status == "ready", let version = current.revision,
              version >= (receipt?.revision ?? revision) else { throw Failure.malformed }
        return (current, receipt == nil)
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

    private struct Reason: Decodable { let error: String; let retryAfter: Int? }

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
        let accepted = path == "preview" || path.hasSuffix("/apply") || path.hasSuffix("/stop")
        switch result.1 {
        case 202 where accepted, 200 where !accepted: break
        case 429:
            if let seconds = (try? JSONDecoder().decode(Reason.self, from: result.0))?.retryAfter {
                throw Failure.retryAfter(seconds)
            }
            throw Failure.http(429)
        case 403:
            if path.hasPrefix("preview") || path == "playlists?provider=spotify" || path.hasPrefix("tracks?provider=spotify&"),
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


extension AccountConnection {
    struct Confirmation: Identifiable {
        let id: UUID
        let target, destination: String
        let revision: Int
        let selected, unique, skipped: Int
        let submit: @MainActor () async throws -> Void
    }

    func preflight(_ draft: Preview) async throws -> Confirmation {
        struct Counts: Decodable { let revision, selected, unique, skipped: Int }
        struct Receipt: Decodable { let id: UUID; let revision: Int }
        guard let ids = draft.selectedIDs, let revision = draft.revision else { throw Failure.malformed }
        let path = "preview/" + draft.id.uuidString.lowercased()
        let body = try JSONSerialization.data(withJSONObject: [
            "targetId": draft.targetId, "confirmed": true, "revision": revision
        ] as [String: Any])
        let counts: Counts = try await request(path + "/preflight", post: true, body: body)
        guard counts.revision == revision, counts.selected == ids.count, counts.unique == Set(ids).count,
              counts.skipped == (draft.total ?? 0) - ids.count else { throw Failure.malformed }
        var used = false
        return Confirmation(id: draft.id, target: draft.targetId, destination: draft.dest,
                            revision: revision, selected: counts.selected,
                            unique: counts.unique, skipped: counts.skipped) {
            guard !used else { throw Failure.busy }
            used = true
            let receipt: Receipt = try await self.request(path + "/apply", post: true, body: body)
            guard receipt.id == draft.id, receipt.revision == revision else { throw Failure.malformed }
        }
    }
}

extension AccountConnection {
    struct Verification: Codable, Equatable {
        struct Saved: Codable, Equatable {
            struct Successor: Codable, Equatable {
                let id: UUID
                let accepted, uncertain, intent, notSent: Int
            }
            let successor: Successor?
            struct Row: Codable, Equatable {
                enum Attempt: String, Codable { case accepted, uncertain, intent, notSent }
                let continuation: Attempt?
                enum Outcome: String, Codable { case added, already, skipped, duplicate, notSent, unverified }
                let position: Int
                let originalPosition: Int?
                let candidateId: String?
                let outcome: Outcome
            }
            let rows: [Row]
            let already, skipped, duplicate, notSent, unverified: Int
            let failed: Int?
            enum Status: String, Codable { case done, partial, unverified }
            let status: Status
            let added: Int?
        }
        let id: UUID
        let targetId: String
        let saved: Saved
        let selected: Int
        let missing, unverified: [String]

        // Absence alone cannot distinguish an unsent ID from delayed visibility.
        var missingUnsent: [Saved.Row] {
            guard saved.successor == nil, saved.status != .done else { return [] }
            var eligible = Set(missing).subtracting(unverified)
            for row in saved.rows where row.outcome != .notSent && row.outcome != .duplicate {
                if let id = row.candidateId { eligible.remove(id) }
            }
            return saved.rows.filter { row in
                guard row.outcome == .notSent, let id = row.candidateId else { return false }
                return eligible.remove(id) != nil
            }
        }
    }

    func prepareContinuation(_ reviewed: Verification) async throws -> [Verification.Saved.Row] {
        guard !reviewed.missingUnsent.isEmpty else { throw Failure.busy }
        let current = try await verify(id: reviewed.id, target: reviewed.targetId)
        guard current == reviewed else { throw Failure.busy }
        return current.missingUnsent
    }

    struct MatchingPause: Decodable {
        let targetId: String?
        let id: UUID
        let stopRequested: Bool
        let saved, remaining: Int?
        let expires: Double?

        func available(at date: Date) -> Bool {
            guard stopRequested, let saved, saved > 0, let remaining, remaining >= 0,
                  let expires else { return false }
            let seconds = expires / 1000 - date.timeIntervalSince1970
            return seconds > 0 && seconds <= 300
        }
    }

    func restoreMatching(_ source: LocalSource, targets: [String]) async throws -> MatchingPause? {
        guard let ownerPipe, ["csv", "chrome"].contains(source.kind), UUID(uuidString: source.id) != nil,
              source.dest == .youtube, !source.partial else { throw Failure.malformed }
        let body = try JSONEncoder().encode(["matching": source.kind, "sourceId": source.id])
        let (data, status) = try await ownerPipe(.status, body)
        guard status == 200 else { throw Failure.http(status) }
        struct MatchingState: Decodable { let state: String }
        switch try JSONDecoder().decode(MatchingState.self, from: data).state {
        case "empty": return nil
        case "busy": throw Failure.busy
        case "paused":
            let pause = try JSONDecoder().decode(MatchingPause.self, from: data)
            guard let target = pause.targetId, targets.contains(target), pause.available(at: Date())
            else { throw Failure.malformed }
            return pause
        default: throw Failure.malformed
        }
    }

    func cancelMatching(_ draft: Preview) async throws -> MatchingPause {
        guard draft.status == "preparing" else { throw Failure.busy }
        let body = try JSONEncoder().encode(["phase": "matching", "targetId": draft.targetId])
        let receipt: MatchingPause = try await request("preview/" + draft.id.uuidString.lowercased() + "/stop",
                                                       post: true, body: body)
        guard receipt.id == draft.id, receipt.stopRequested else { throw Failure.malformed }
        return receipt
    }

    func stopTransfer(_ draft: Preview) async throws {
        guard draft.supportedDirection, draft.status == "applying",
              draft.transfer?.status == .applying, draft.stopRequested != true,
              let revision = draft.revision else { throw Failure.busy }
        let body = try JSONSerialization.data(withJSONObject: ["targetId": draft.targetId, "revision": revision] as [String: Any])
        try await stop(draft, body: body)
    }

    private func stop(_ draft: Preview, body: Data) async throws {
        struct Receipt: Decodable { let id: UUID; let stopRequested: Bool }
        let receipt: Receipt = try await request("preview/" + draft.id.uuidString.lowercased() + "/stop",
                                                 post: true, body: body)
        guard receipt.id == draft.id, receipt.stopRequested else { throw Failure.malformed }
    }

    func verify(id: UUID, target: String) async throws -> Verification {
        // The authenticated journal resolves the provider. Playlist ID formats overlap.
        guard target.range(of: #"^[A-Za-z0-9_-]{2,100}\z"#, options: .regularExpression) != nil else { throw Failure.malformed }
        let result: Verification = try await request("preview/" + id.uuidString.lowercased() + "/verify",
            post: true, body: JSONEncoder().encode(["targetId": target]))
        guard result.id == id, result.targetId == target, result.selected >= result.missing.count,
              result.saved.rows.enumerated().allSatisfy({ $0.element.position == $0.offset + 1 }),
              Set(result.saved.rows.compactMap(\.candidateId)).count == result.selected,
              Set(result.unverified).isSubset(of: Set(result.missing)) else { throw Failure.malformed }
        return result
    }
}

#if DEBUG || POTOK_PREVIEW
extension AccountConnection {
    struct SyncSubsetSelection {
        private(set) var selected: Set<Int> = []
        private(set) var ids: [Int: String] = [:]
        private var context = ""
        mutating func update(ids: [Int: String], context: String) {
            if self.ids != ids || self.context != context { selected.removeAll() }
            self.ids = ids
            self.context = context
        }
        mutating func set(_ position: Int, selected value: Bool) {
            guard ids[position] != nil else { return }
            if value {
                guard selected.contains(position) || selected.count < CSVSync.limit else { return }
                selected.insert(position)
            } else { selected.remove(position) }
        }
        mutating func selectNext(verified: [Int:String], context expected: String,
                                 history: AccountProcess.History, parent: UUID, source: String,
                                 parentSource: String, target: String, revision: Int) -> Bool {
            guard !expected.isEmpty, context == expected, ids == verified, !ids.isEmpty,
                  Set(ids.values).count == ids.count, !history.incomplete else { return false }
            if let prior = history.sync {
                guard prior.parentId.flatMap(UUID.init(uuidString:)) == parent,
                      prior.sourceId == source, prior.parentSourceId == parentSource,
                      prior.targetId == target, prior.revision == revision,
                      prior.running != true, prior.code == nil, !prior.rows.isEmpty,
                      prior.rows.allSatisfy({ $0.status == .accepted && $0.id != nil }),
                      Set(prior.rows.compactMap(\.id)).count == prior.rows.count,
                      Set(prior.rows.compactMap(\.id)).isDisjoint(with:Set(ids.values)) else { return false }
            }
            selected = Set(ids.keys.sorted().prefix(CSVSync.limit))
            return true
        }
        mutating func clear() { selected.removeAll() }
        var ordered: [Int] { selected.sorted() }
    }

    @MainActor
    final class CSVSubsetConsent: ObservableObject {
        struct Item: Decodable, Equatable { let position: Int, id: String }
        private struct Response: Decodable {
            let readOnly: Bool, checked: Bool?, confirmation: String?, expires: Double?, missing: [Item]
        }
        @Published private(set) var busy = false
        @Published private(set) var issue: Failure?
        @Published private(set) var items: [Item] = []
        @Published private(set) var expires: Date?
        @Published private(set) var confirmed = false
        @Published private(set) var reservationUncertain = false
        @Published private(set) var reservationRun: UUID?
        private(set) var reservationAttempted = false
        private var reservationConfirmation: String?
        @Published private(set) var startUncertain = false
        @Published private(set) var running = false
        @Published private(set) var outcomes: [Int: CSVSync.Outcome] = [:]
        private(set) var startAttempted = false
        private var expectedFull: [Int:String] = [:]
        private var expectedOwner: String?
        private var token: String?
        private var path = ""
        private var base: [String: Any] = [:]
        private var generation = 0

        func invalidate() {
            generation += 1
            token = nil
            items = []
            expires = nil
            issue = nil
            confirmed = false
            if reservationAttempted { reservationUncertain = true }
            reservationRun = nil
            reservationConfirmation = nil
            running = false
            stopRequested = false
            outcomes = [:]
            if startAttempted { startUncertain = true }
            expectedFull = [:]
            expectedOwner = nil
        }

        func prepare(_ api: AccountConnection, _ draft: Preview, rows: [AccountProcess.CSVRow],
                     full: [Int: String], selected: [Int], ownerContext: String? = nil) async {
            guard !busy else { return }
            invalidate()
            let version = generation
            busy = true
            defer { busy = false }
            do {
                guard (1...CSVSync.limit).contains(selected.count), Set(selected).count == selected.count,
                      selected == selected.sorted(), selected.allSatisfy({ full[$0] != nil }),
                      let source = rows.first?.importId, let revision = draft.revision else { throw Failure.malformed }
                let plan: MissingDelta = try await api.deltaResponse(draft, rows: rows, missingOnly: true, prepare: true)
                guard version == generation else { return }
                guard try api.checkedMissing(plan, draft, rows) == full, let first = plan.confirmation,
                      let planExpiry = plan.expires, planExpiry > Date().timeIntervalSince1970 * 1000 else { throw Failure.busy }
                let requestPath = "preview/" + draft.id.uuidString.lowercased() + "/delta"
                let input: [String: Any] = ["sourceId": source, "targetId": draft.targetId, "revision": revision,
                    "missingOnly": true, "syncAction": "subset", "confirmation": first,
                    "ids": selected.compactMap { full[$0] }]
                let response: Response = try await api.request(requestPath, post: true,
                    body: JSONSerialization.data(withJSONObject: input))
                let expected = selected.compactMap { position in full[position].map { Item(position: position, id: $0) } }
                guard response.readOnly, response.missing == expected, let nonce = response.confirmation,
                      let deadline = response.expires, deadline <= planExpiry,
                      deadline > Date().timeIntervalSince1970 * 1000 else { throw Failure.malformed }
                guard version == generation else { return }
                path = requestPath
                base = ["sourceId":source, "targetId":draft.targetId, "revision":revision, "missingOnly":true]
                items = response.missing
                expires = Date(timeIntervalSince1970: deadline / 1000)
                token = nonce
                expectedFull = full
                expectedOwner = ownerContext
            } catch {
                if version == generation { issue = error as? Failure ?? .offline }
            }
        }

        private struct Reservation: Decodable {
            let readOnly, reserved: Bool
            let run, confirmation: String
            let expires: Double
            let missing: [Item]
        }

        // Internal only. No UI invokes reservation until recovery and start are connected.
        func reserve(_ api: AccountConnection, _ draft: Preview, rows: [AccountProcess.CSVRow],
                     full: [Int:String], selected: [Int], ownerContext: String) async {
            guard !busy, !reservationAttempted, let token, let expires else { return }
            guard !ownerContext.isEmpty, expectedOwner == ownerContext, full == expectedFull,
                  selected == items.map(\.position),
                  selected.map({ full[$0] }) == items.map({ Optional($0.id) }),
                  rows.first?.importId == (base["sourceId"] as? String),
                  draft.targetId == (base["targetId"] as? String),
                  draft.revision == (base["revision"] as? Int),
                  path == "preview/" + draft.id.uuidString.lowercased() + "/delta",
                  expires > Date() else { invalidate(); issue = .busy; return }
            self.token = nil
            reservationAttempted = true
            reservationUncertain = true
            let version = generation
            busy = true
            defer { busy = false }
            do {
                var input = base
                input["syncAction"] = "subset-reserve"
                input["confirmation"] = token
                input["confirmed"] = true
                let result: Reservation = try await api.request(path, post:true,
                    body: JSONSerialization.data(withJSONObject: input))
                guard result.readOnly, result.reserved, result.missing == items,
                      let run = UUID(uuidString: result.run), UUID(uuidString: result.confirmation) != nil,
                      result.expires <= expires.timeIntervalSince1970 * 1000,
                      result.expires > Date().timeIntervalSince1970 * 1000 else { throw Failure.malformed }
                guard version == generation else { return }
                reservationRun = run
                reservationConfirmation = result.confirmation
                self.expires = Date(timeIntervalSince1970: result.expires / 1000)
                reservationUncertain = false
            } catch {
                if version == generation { issue = error as? Failure ?? .offline }
            }
        }

        // One explicit confirmation covers one reservation and at most one start.
        func apply(_ api: AccountConnection, _ draft: Preview, rows: [AccountProcess.CSVRow],
                   full: [Int:String], selected: [Int], ownerContext: String, approved: Bool) async {
            guard approved, !busy, !reservationAttempted else { return }
            let version = generation
            await reserve(api, draft, rows:rows, full:full, selected:selected, ownerContext:ownerContext)
            guard version == generation, !Task.isCancelled, !reservationUncertain, reservationRun != nil else { return }
            await start(api, ownerContext:ownerContext, approved:true)
        }

        private struct StartReceipt: Decodable { let run: String, running: Bool }

        // An explicit action is required. Any attempted start consumes its local capability.
        func start(_ api: AccountConnection, ownerContext: String, approved: Bool) async {
            guard !busy, !startAttempted, approved, !reservationUncertain,
                  !ownerContext.isEmpty, ownerContext == expectedOwner,
                  let run = reservationRun, let nonce = reservationConfirmation,
                  let expires, expires > Date() else { return }
            reservationConfirmation = nil
            startAttempted = true
            startUncertain = true
            let version = generation
            busy = true
            defer { busy = false }
            do {
                var input = base
                input["syncAction"] = "start"
                input["run"] = run.uuidString.lowercased()
                input["compact"] = true
                input["confirmation"] = nonce
                input["confirmed"] = true
                let result: StartReceipt = try await api.request(path, post:true,
                    body: JSONSerialization.data(withJSONObject: input))
                guard UUID(uuidString: result.run) == run, result.running else { throw Failure.malformed }
                guard version == generation else { return }
                running = true
                startUncertain = false
                issue = nil
            } catch {
                if version == generation { running = false; issue = error as? Failure ?? .offline }
            }
        }

        func refreshStatus(_ api: AccountConnection, ownerContext: String) async {
            guard !busy, startAttempted, !ownerContext.isEmpty, ownerContext == expectedOwner,
                  let run = reservationRun else { return }
            let version = generation
            busy = true
            defer { busy = false }
            do {
                var input = base
                input["syncAction"] = "status"
                input["run"] = run.uuidString.lowercased()
                input["compact"] = true
                let result: CSVSync.Receipt = try await api.request(path, post:true,
                    body: JSONSerialization.data(withJSONObject: input))
                guard result.targetId == (base["targetId"] as? String),
                      result.revision == (base["revision"] as? Int),
                      result.rows.map(\.position) == items.map(\.position),
                      result.running == nil || (result.run.flatMap { UUID(uuidString: $0) }) == run else { throw Failure.malformed }
                guard version == generation else { return }
                outcomes = Dictionary(uniqueKeysWithValues: result.rows.map { ($0.position, $0.status) })
                running = result.running == true
                startUncertain = false
                issue = result.code.map { .http($0) }
            } catch {
                if version == generation { outcomes = [:]; running = false; startUncertain = true; issue = error as? Failure ?? .offline }
            }
        }

        // Restore only a verified history entry, with no capability to reserve or start.
        func restore(_ history: AccountProcess.History, run: UUID, parent: UUID, source: String,
                     target: String, revision: Int, ownerContext: String) throws {
            guard !busy, !ownerContext.isEmpty, !history.incomplete, let receipt = history.sync,
                  receipt.run.flatMap({ UUID(uuidString: $0) }) == run,
                  receipt.parentId.flatMap({ UUID(uuidString: $0) }) == parent,
                  receipt.sourceId == source, receipt.targetId == target, receipt.revision == revision,
                  !receipt.rows.isEmpty, receipt.rows.count <= CSVSync.limit,
                  receipt.rows.map(\.position) == Array(Set(receipt.rows.map(\.position))).sorted(),
                  receipt.rows.allSatisfy({ $0.position > 0 }) else { throw Failure.malformed }
            invalidate()
            reservationAttempted = true
            startAttempted = true
            reservationRun = run
            expectedOwner = ownerContext
            path = "preview/" + parent.uuidString.lowercased() + "/delta"
            base = ["sourceId":source, "targetId":target, "revision":revision, "missingOnly":true]
            items = receipt.rows.map { Item(position:$0.position, id:"") }
            outcomes = Dictionary(uniqueKeysWithValues: receipt.rows.map { ($0.position, $0.status) })
            running = false
            startUncertain = false
        }

        private struct StopReceipt: Decodable { let run: String, stopRequested: Bool }
        @Published private(set) var stopRequested = false

        func stop(_ api: AccountConnection, ownerContext: String) async {
            guard !busy, running, !stopRequested, startAttempted,
                  !ownerContext.isEmpty, ownerContext == expectedOwner, let run = reservationRun else { return }
            let version = generation
            busy = true
            defer { busy = false }
            do {
                var input = base
                input["syncAction"] = "stop"
                input["run"] = run.uuidString.lowercased()
                input["compact"] = true
                let receipt: StopReceipt = try await api.request(path, post:true,
                    body: JSONSerialization.data(withJSONObject: input))
                guard UUID(uuidString:receipt.run) == run, receipt.stopRequested else { throw Failure.malformed }
                if version == generation { stopRequested = true; issue = nil }
            } catch {
                if version == generation { issue = error as? Failure ?? .offline; startUncertain = true }
            }
        }

        func confirm(_ api: AccountConnection) async {
            guard !busy, let token, let expires else { return }
            self.token = nil
            guard expires > Date() else { issue = .busy; items = []; return }
            let version = generation
            busy = true
            defer { busy = false }
            do {
                var input = base
                input["syncAction"] = "subset-confirm"
                input["confirmation"] = token
                input["confirmed"] = true
                let response: Response = try await api.request(path, post:true,
                    body: JSONSerialization.data(withJSONObject: input))
                guard response.readOnly, response.checked == true, response.missing == items,
                      expires > Date() else { throw Failure.malformed }
                if version == generation { confirmed = true }
            } catch {
                if version == generation { items = []; issue = error as? Failure ?? .offline }
            }
        }
    }

    struct SyncProgressSummary {
        let remaining: Int
        let accepted: Int
        let uncertain: Int
        let notSent: Int
        let needsRefresh: Bool
        let next: Int?
        let minimumConfirmations: Int?

        init(ids: [Int:String], rows: [CSVSync.Receipt.Row], contextVerified: Bool, active: Bool) {
            remaining = ids.count
            accepted = rows.filter { $0.status == .accepted }.count
            uncertain = rows.filter { $0.status == .uncertain }.count
            notSent = rows.filter { $0.status == .notSent }.count
            let attempted = Set(rows.compactMap(\.id))
            needsRefresh = !contextVerified || active || uncertain > 0 || notSent > 0 ||
                rows.contains(where: { $0.id == nil }) || !attempted.isDisjoint(with: Set(ids.values))
            next = needsRefresh ? nil : min(ids.count, CSVSync.limit)
            minimumConfirmations = needsRefresh ? nil : ids.count / CSVSync.limit + (ids.count % CSVSync.limit == 0 ? 0 : 1)
        }
    }

    @MainActor
    final class SyncHistoryScreen: ObservableObject {
        struct Context: Equatable {
            let parent: UUID, source: String, target: String, revision: Int
            let account: String, generation: Int
        }
        @Published private(set) var rows: [CSVSync.Receipt.Row] = []
        @Published private(set) var failed = false
        @Published private(set) var loadedContext: Context?
        @Published private(set) var active = false
        private var generation = 0

        func clear() { generation += 1; rows = []; failed = false; loadedContext = nil; active = false }
        func load(_ context: Context?, history: () async throws -> AccountProcess.History) async {
            clear()
            let version = generation
            guard let context, !context.account.isEmpty else { return }
            do {
                let result = try await history()
                guard version == generation, !Task.isCancelled else { return }
                guard !result.incomplete else { failed = true; return }
                guard let receipt = result.sync else { loadedContext = context; return }
                guard let raw = receipt.run, let run = UUID(uuidString: raw) else { failed = true; return }
                let model = CSVSubsetConsent()
                try model.restore(result, run:run, parent:context.parent, source:context.source,
                                  target:context.target, revision:context.revision,
                                  ownerContext:"\(context.generation)|\(context.account)")
                rows = receipt.rows
                active = receipt.running == true || receipt.code != nil
                loadedContext = context
            } catch {
                if version == generation && !Task.isCancelled { rows = []; failed = true }
            }
        }
    }

    @MainActor
    final class SyncHistoryReport: ObservableObject {
        @Published private(set) var receipt: CSVSync.Receipt?
        @Published private(set) var failed = false
        private var generation = 0
        func clear() { generation += 1; receipt = nil; failed = false }
        func load(expected: CSVSync.Receipt, history: () async throws -> AccountProcess.History) async {
            clear()
            let version = generation
            do {
                let result = try await history()
                guard version == generation, !Task.isCancelled else { return }
                guard !result.incomplete, let fresh = result.sync,
                      let run = fresh.run, UUID(uuidString: run) != nil, run == expected.run,
                      let parent = fresh.parentId, UUID(uuidString: parent) != nil, parent == expected.parentId,
                      let source = fresh.sourceId, UUID(uuidString: source) != nil, source == expected.sourceId,
                      fresh.parentSourceId == expected.parentSourceId, fresh.subset == expected.subset,
                      fresh.targetId == expected.targetId, fresh.revision == expected.revision,
                      !fresh.rows.isEmpty, fresh.rows.count <= CSVSync.limit,
                      fresh.rows.map(\.position) == Array(Set(fresh.rows.map(\.position))).sorted(),
                      fresh.rows.map(\.position) == expected.rows.map(\.position),
                      fresh.rows.map(\.id) == expected.rows.map(\.id),
                      Set(fresh.rows.compactMap(\.id)).count == fresh.rows.count,
                      fresh.rows.allSatisfy({ row in row.position > 0 && row.id?.range(
                        of:#"^[a-zA-Z0-9_-]{11}\z"#, options:.regularExpression) != nil })
                else { throw Failure.malformed }
                receipt = fresh
            } catch {
                if version == generation && !Task.isCancelled { failed = true }
            }
        }
    }

    @MainActor
    final class SyncReservationRecovery: ObservableObject {
        private struct Reply: Decodable { let run: String, cancelled: Bool, started: Bool }
        enum State: Equatable { case unknown, unstarted, started, cancelled }
        @Published private(set) var state: State = .unknown
        @Published private(set) var busy = false
        @Published private(set) var failed = false
        private var generation = 0
        func clear() { generation += 1; state = .unknown; failed = false }

        func lookup(_ api: AccountConnection, receipt: CSVSync.Receipt) async {
            await execute(api, receipt:receipt, cancel:false)
        }
        func cancel(_ api: AccountConnection, receipt: CSVSync.Receipt) async {
            guard state == .unstarted else { return }
            await execute(api, receipt:receipt, cancel:true)
        }
        private func execute(_ api: AccountConnection, receipt: CSVSync.Receipt, cancel: Bool) async {
            guard !busy else { return }
            state = .unknown
            failed = false
            let version = generation
            busy = true
            defer { busy = false }
            do {
                guard receipt.subset == true, let run = receipt.run, UUID(uuidString:run) != nil,
                      let parent = receipt.parentId, UUID(uuidString:parent) != nil,
                      let parentSource = receipt.parentSourceId, UUID(uuidString:parentSource) != nil,
                      let source = receipt.sourceId, UUID(uuidString:source) != nil,
                      (1...CSVSync.limit).contains(receipt.rows.count),
                      receipt.rows.map(\.position) == Array(Set(receipt.rows.map(\.position))).sorted(),
                      receipt.rows.allSatisfy({ $0.position > 0 && $0.id != nil }),
                      Set(receipt.rows.compactMap(\.id)).count == receipt.rows.count else { throw Failure.malformed }
                let input: [String:Any] = ["syncAction":cancel ? "subset-cancel" : "subset-lookup",
                    "run":run.lowercased(), "sourceId":source, "parentSourceId":parentSource,
                    "targetId":receipt.targetId, "revision":receipt.revision, "missingOnly":true,
                    "ids":receipt.rows.compactMap(\.id)]
                let result: Reply = try await api.request("preview/" + parent.lowercased() + "/delta", post:true,
                    body:JSONSerialization.data(withJSONObject:input))
                guard UUID(uuidString:result.run) == UUID(uuidString:run),
                      !(result.cancelled && result.started), !cancel || result.cancelled else { throw Failure.malformed }
                guard version == generation else { return }
                state = result.cancelled ? .cancelled : result.started ? .started : .unstarted
            } catch { if version == generation { failed = true } }
        }
    }

    @MainActor
    final class CSVSync: ObservableObject {
        static let limit = 10
        enum Outcome: String, Decodable { case accepted, uncertain, notSent }
        private struct Ticket: Decodable {
            let reserved: Bool, run: String, confirmation: String, expires: Double
        }
        private struct Ack: Decodable { let run: String, running: Bool?, stopRequested: Bool? }
        @Published private(set) var running = false
        @Published private(set) var stopping = false
        struct Receipt: Decodable {
            let run: String?, running: Bool?, stopRequested: Bool?, code: Int?
            struct Row: Decodable { let position: Int, status: Outcome; let id: String? }
            let targetId: String, revision: Int, rows: [Row]
            let parentId: String?, parentSourceId: String?, sourceId: String?
            let subset: Bool?
        }
        @Published private(set) var busy = false
        @Published private(set) var submitted = false
        @Published private(set) var expires: Date?
        @Published private(set) var issue: Failure?
        @Published private(set) var outcomes: [Int: Outcome] = [:]
        private var prepared: MissingDelta?
        private var path = ""
        private var reference: [String: Any] = [:]
        var canRead: Bool { reference["run"] != nil }

        func prepare(_ api: AccountConnection, _ draft: Preview, _ rows: [AccountProcess.CSVRow],
                     ids: [Int: String]) async {
            guard !busy, !submitted else { return }
            busy = true
            defer { busy = false }
            prepared = nil
            expires = nil
            issue = nil
            do {
                guard (1...Self.limit).contains(ids.count) else { throw Failure.malformed }
                let plan: MissingDelta = try await api.deltaResponse(draft, rows: rows, missingOnly: true, prepare: true)
                guard try api.checkedMissing(plan, draft, rows) == ids, plan.confirmation != nil,
                      let deadline = plan.expires else { throw Failure.busy }
                path = "preview/" + draft.id.uuidString.lowercased() + "/delta"
                prepared = plan
                expires = Date(timeIntervalSince1970: deadline / 1000)
            } catch { issue = error as? Failure ?? .offline }
        }

        func confirm(_ api: AccountConnection) async {
            guard !busy, !submitted, let plan = prepared, let nonce = plan.confirmation else { return }
            prepared = nil
            guard let expires, expires > Date() else { issue = .busy; return }
            busy = true
            submitted = true
            defer { busy = false }
            let items = plan.missing.map { ["position": $0.position, "id": $0.id] as [String: Any] }
            reference = ["sourceId": plan.sourceId, "targetId": plan.targetId, "revision": plan.revision,
                         "missingOnly": true, "missing": items]
            do {
                let ticket: Ticket = try await api.request(path, post: true, body: payload("reserve", nonce))
                guard ticket.reserved, UUID(uuidString: ticket.run) != nil else { throw Failure.malformed }
                reference["run"] = ticket.run
                guard expires > Date(), ticket.expires > Date().timeIntervalSince1970 * 1000 else { throw Failure.busy }
                let ack: Ack = try await api.request(path, post: true, body: payload("start", ticket.confirmation))
                guard ack.run == ticket.run, ack.running == true else { throw Failure.malformed }
                running = true
            } catch { issue = error as? Failure ?? .offline }
        }

        func refresh(_ api: AccountConnection) async {
            guard !busy, canRead else { return }
            busy = true
            defer { busy = false }
            do { try await read(api) }
            catch { invalidate(error) }
        }

        func stop(_ api: AccountConnection) async {
            guard running, !busy, !stopping else { return }
            busy = true
            defer { busy = false }
            do {
                let ack: Ack = try await api.request(path, post: true, body: payload("stop", nil))
                guard ack.run == (reference["run"] as? String), ack.stopRequested == true else { throw Failure.malformed }
                stopping = true
            } catch { invalidate(error) }
        }

        private func invalidate(_ error: Error) {
            running = false
            stopping = false
            outcomes = [:]
            issue = error as? Failure ?? .offline
        }

        private func payload(_ action: String, _ nonce: String?) throws -> Data {
            // Keep the checked positions locally for receipt validation. The nonce binds the server copy.
            var input = reference
            input.removeValue(forKey: "missing")
            input["compact"] = true
            input["syncAction"] = action
            if let nonce { input["confirmed"] = true; input["confirmation"] = nonce }
            return try JSONSerialization.data(withJSONObject: input)
        }

        private func read(_ api: AccountConnection) async throws {
            let receipt: Receipt = try await api.request(path, post: true,
                body: payload("status", nil))
            guard receipt.running == nil || receipt.run == (reference["run"] as? String) else { throw Failure.malformed }
            guard receipt.targetId == (reference["targetId"] as? String),
                  receipt.revision == (reference["revision"] as? Int),
                  let items = reference["missing"] as? [[String: Any]],
                  receipt.rows.map(\.position) == items.compactMap({ $0["position"] as? Int })
            else { throw Failure.malformed }
            running = receipt.running == true
            stopping = receipt.stopRequested == true
            issue = receipt.code.map { Failure.http($0) }
            outcomes = Dictionary(uniqueKeysWithValues: receipt.rows.map { ($0.position, $0.status) })
        }
    }
}
#endif
