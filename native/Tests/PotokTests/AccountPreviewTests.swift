import XCTest
@testable import Potok

final class AccountPreviewTests: XCTestCase {
    @MainActor
    func testCSVReportLabelsRequireExactLiveSnapshot() throws {
        let id = UUID(), sourceID = UUID().uuidString
        let source = AccountConnection.LocalSource(kind:"csv", id:sourceID, dest:.youtube, partial:false)
        let tracks: [[String:Any]] = [
            ["position":1, "originalPosition":1, "status":"review", "source":["title":"Север", "artist":"Artist A"], "options":[]],
            ["position":2, "originalPosition":2, "status":"review", "source":["title":"Север", "artist":"Artist B"], "options":[]]
        ]
        let snapshot: [String:Any] = ["id":id.uuidString, "source":"csv", "sourceId":sourceID,
            "dest":"youtube", "targetId":"PL_fixture", "status":"ready", "processed":2,
            "total":2, "importPartial":false, "rows":tracks]
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from:JSONSerialization.data(withJSONObject:snapshot))
        let binding = try XCTUnwrap(CSVReportLabels(draft:draft, source:source))
        var report: [String:Any] = ["id":id.uuidString, "targetId":"PL_fixture", "selected":2,
            "missing":["a","b"], "unverified":["a"], "saved":["status":"unverified", "already":0,
                "skipped":0, "duplicate":0, "notSent":1, "unverified":1, "rows":[
                    ["position":1, "originalPosition":1, "candidateId":"a", "outcome":"unverified"],
                    ["position":2, "originalPosition":2, "candidateId":"b", "outcome":"notSent"]]]]
        let verified = try JSONDecoder().decode(AccountConnection.Verification.self, from:JSONSerialization.data(withJSONObject:report))
        let labels = try XCTUnwrap(binding.labels(for:verified))
        XCTAssertEqual(ReportRowFilter.all.rows(verified.saved.rows, query:"север", labels:labels).map(\.position), [1, 2])
        XCTAssertEqual(ReportRowFilter.notSent.rows(verified.saved.rows, query:"artist b", labels:labels).map(\.position), [2])
        XCTAssertTrue(ReportRowFilter.attention.rows(verified.saved.rows, query:"artist b", labels:labels).isEmpty)
        XCTAssertNil(CSVReportLabels(draft:draft, source:.init(kind:"csv", id:UUID().uuidString, dest:.youtube, partial:false)))
        XCTAssertNil(CSVReportLabels(draft:draft, source:.init(kind:"csv", id:sourceID, dest:.youtube, partial:true)))
        report["id"] = UUID().uuidString
        let other = try JSONDecoder().decode(AccountConnection.Verification.self, from:JSONSerialization.data(withJSONObject:report))
        XCTAssertNil(binding.labels(for:other))
        report["id"] = id.uuidString; report["targetId"] = "PL_other"
        let wrongTarget = try JSONDecoder().decode(AccountConnection.Verification.self, from:JSONSerialization.data(withJSONObject:report))
        XCTAssertNil(binding.labels(for:wrongTarget))
        report["targetId"] = "PL_fixture"
        var saved = try XCTUnwrap(report["saved"] as? [String:Any])
        var changedRows = try XCTUnwrap(saved["rows"] as? [[String:Any]])
        changedRows[1]["originalPosition"] = 9
        saved["rows"] = changedRows; report["saved"] = saved
        let wrongPosition = try JSONDecoder().decode(AccountConnection.Verification.self, from:JSONSerialization.data(withJSONObject:report))
        XCTAssertNil(binding.labels(for:wrongPosition))
        XCTAssertTrue(ReportRowFilter.all.rows(verified.saved.rows, query:"север").isEmpty)
    }
    @MainActor
    func testManualVerificationAfterConnectionLossAndAccountChange() async throws {
        let id = UUID(), target = "PL_fixture"
        var mode = 0
        var paths: [String] = []
        let api = try AccountConnection(port:4317, transport: { request in
            paths.append(try XCTUnwrap(request.url?.path))
            XCTAssertEqual(request.httpMethod, "POST")
            if mode == 0 { throw URLError(.notConnectedToInternet) }
            if mode == 1 { return (Data(), 403) }
            let rows: [[String:Any]] = [
                ["position":1, "candidateId":"A", "outcome":"added"],
                ["position":2, "candidateId":"B", "outcome":"unverified"],
                ["position":3, "candidateId":"C", "outcome":"notSent"]
            ]
            let result: [String:Any] = ["id":id.uuidString, "targetId":target, "selected":3,
                "missing":["B","C"], "unverified":["B"],
                "saved":["status":"partial", "added":1, "already":0, "skipped":0, "duplicate":0,
                         "notSent":1, "unverified":1, "rows":rows]]
            return (try JSONSerialization.data(withJSONObject:result), 200)
        })
        do { _ = try await api.verify(id:id, target:target); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .offline) }
        XCTAssertTrue(try XCTUnwrap(AccountVerification.reconnectHelp(.offline, ru:true)).contains("Перенос не запускается"))
        mode = 1
        do { _ = try await api.verify(id:id, target:target); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .forbidden) }
        XCTAssertTrue(try XCTUnwrap(AccountVerification.reconnectHelp(.forbidden, ru:false)).contains("same account"))
        mode = 2
        let report = try await api.verify(id:id, target:target)
        XCTAssertEqual(report.unverified, ["B"])
        XCTAssertEqual(report.saved.rows.map(\.outcome), [.added, .unverified, .notSent])
        XCTAssertEqual(report.missingUnsent.map(\.position), [3])
        XCTAssertEqual(paths, Array(repeating:"/api/preview/" + id.uuidString.lowercased() + "/verify", count:3))
    }
    func testRecoveredReportCSVPreservesFilterOrderAndEscapesCells() throws {
        let rows: [[String:Any]] = [
            ["position":1, "originalPosition":7, "candidateId":"Track,\"Live\"\nMix", "outcome":"unverified", "continuation":"uncertain"],
            ["position":2, "candidateId":" \t=1+1", "outcome":"notSent", "continuation":"intent"],
            ["position":3, "candidateId":NSNull(), "outcome":"skipped"]
        ]
        let saved = try JSONSerialization.data(withJSONObject:rows)
        let decoded = try JSONDecoder().decode([AccountConnection.Verification.Saved.Row].self, from:saved)
        let restored = try JSONDecoder().decode([AccountConnection.Verification.Saved.Row].self, from:JSONEncoder().encode(decoded))
        let all = String(decoding:VerificationCSVFile(rows:restored, ru:false).data, as:UTF8.self)
        XCTAssertEqual(all, "position,candidate_id,status,continuation\r\n" +
            "\"7\",\"Track,\"\"Live\"\"\nMix\",\"Unverified\",\"Unknown\"\r\n" +
            "\"2\",\"' \t=1+1\",\"Not sent\",\"Pending\"\r\n" +
            "\"3\",\"—\",\"Skipped\",\"\"\r\n")
        let filtered = ReportRowFilter.attention.rows(restored)
        XCTAssertEqual(filtered.map(\.position), [1, 2])
        XCTAssertEqual(ReportRowFilter.attention.rows(restored, query:"live").map(\.position), [1])
        XCTAssertEqual(ReportRowFilter.attention.rows(restored, query:" #7 ").map(\.position), [1])
        XCTAssertTrue(ReportRowFilter.attention.rows(restored, query:"#1").isEmpty)
        XCTAssertEqual(ReportRowFilter.attention.rows(restored, query:"2").map(\.position), [2])
        XCTAssertTrue(ReportRowFilter.skipped.rows(restored, query:"live").isEmpty)
        XCTAssertEqual(ReportRowFilter.all.rows(restored, query:"  ").map(\.position), [1, 2, 3])
        let searched = VerificationCSVFile(rows:ReportRowFilter.attention.rows(restored, query:"live"), ru:false).data
        let csvSearch = String(decoding:searched, as:UTF8.self)
        XCTAssertTrue(csvSearch.contains("Track,"))
        XCTAssertFalse(csvSearch.contains("=1+1"))
        XCTAssertEqual(restored, decoded)
        let partial = String(decoding:VerificationCSVFile(rows:filtered, ru:true).data, as:UTF8.self)
        XCTAssertTrue(partial.contains("Не подтверждено"))
        XCTAssertTrue(partial.contains("Нет ответа"))
        XCTAssertFalse(partial.contains("Пропущено"))
        for value in ["=1", "+1", "-1", "@x", "\ttext", "\rtext", "\ntext", "\u{0000}=1"] {
            let payload: [[String:Any]] = [["position":1, "candidateId":value, "outcome":"notSent"]]
            let row = try JSONDecoder().decode([AccountConnection.Verification.Saved.Row].self,
                from:JSONSerialization.data(withJSONObject:payload))
            let text = String(decoding:VerificationCSVFile(rows:row, ru:false).data, as:UTF8.self)
            XCTAssertTrue(text.contains("\"'" + value.replacingOccurrences(of:"\"", with:"\"\"") + "\""), value.debugDescription)
        }
    }
    @MainActor
    func testCSVSkipsCheckedBeforeExplicitSearch() async throws {
        let id = UUID(), source = UUID().uuidString
        let ticket = String(repeating:"a", count:64)
        var commands: [String] = []
        let track = ["id":"a", "title":"Song", "artist":"Artist"]
        let api = try AccountConnection(port:4317, transport: { request in
            let path = try XCTUnwrap(request.url?.path)
            if request.httpMethod == "POST" {
                let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String:String])
                commands.append(path)
                if path == "/api/preview/csv-checkpoint" {
                    XCTAssertEqual(payload, ["sourceId":source, "targetId":"PL_fixture"])
                    return (try JSONSerialization.data(withJSONObject:["count":1, "ticket":ticket]), 200)
                }
                XCTAssertEqual(path, "/api/preview")
                XCTAssertEqual(payload["restoreSkips"], ticket)
            }
            let row: [String:Any] = ["position":1, "source":track, "status":"skipped", "options":[]]
            let review: [String:Any] = ["sequence":1, "generation":0, "choices":["0":NSNull()], "bulk":[], "reviewed":[]]
            let snapshot: [String:Any] = ["id":id.uuidString, "source":"csv", "sourceId":source,
                "dest":"youtube", "targetId":"PL_fixture", "status":"ready", "processed":1,
                "total":1, "sourceExpected":1, "importPartial":false, "revision":1, "review":review, "rows":[row]]
            return (try JSONSerialization.data(withJSONObject:snapshot), request.httpMethod == "POST" ? 202 : 200)
        })
        let input = AccountConnection.LocalSource(kind:"csv", id:source, dest:.youtube, partial:false)
        let count = try await api.csvSkipPreflight(input, target:"PL_fixture")
        XCTAssertEqual(count.count, 1)
        let draft = try await api.preview(imported:input, target:"PL_fixture", id:nil, restoreSkips:count.ticket)
        XCTAssertEqual(draft.decision(at:1), .skipped)
        XCTAssertEqual(commands, ["/api/preview/csv-checkpoint", "/api/preview"])
    }
    @MainActor
    func testCSVSkipCheckpointUsesExplicitOwnerCommands() async throws {
        let id = UUID(), source = UUID().uuidString
        let track = ["id":"a", "title":"Song", "artist":"Artist"]
        var revision = 0
        var choices: [String:Any] = [:]
        var commands: [String] = []
        let api = try AccountConnection(port: 4317, transport: { request in
            if request.httpMethod == "POST" {
                XCTAssertTrue(request.url?.path.hasSuffix("/csv-checkpoint") == true)
                let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String:Any])
                let action = try XCTUnwrap(payload["action"] as? String)
                XCTAssertEqual(payload["revision"] as? Int, revision)
                commands.append(action)
                if action == "restore" { revision += 1; choices = ["0":NSNull()] }
                return (try JSONSerialization.data(withJSONObject: ["revision":revision, "skipped":1]), 200)
            }
            let row: [String:Any] = ["position":1, "source":track, "status":"review", "options":[track]]
            let review: [String:Any] = ["sequence":revision, "generation":0, "choices":choices, "bulk":[], "reviewed":[]]
            let snapshot: [String:Any] = ["id":id.uuidString, "source":"csv", "sourceId":source,
                "dest":"youtube", "targetId":"PL_fixture", "status":"ready", "processed":1,
                "total":1, "sourceExpected":1, "importPartial":false, "revision":revision, "review":review, "rows":[row]]
            return (try JSONSerialization.data(withJSONObject:snapshot), 200)
        })
        let input = AccountConnection.LocalSource(kind:"csv", id:source, dest:.youtube, partial:false)
        let draft = try await api.preview(imported:input, target:"PL_fixture", id:id)
        let (saved, count) = try await api.csvCheckpoint(draft, restore:false)
        XCTAssertEqual(count, 1)
        let (restored, _) = try await api.csvCheckpoint(saved, restore:true)
        XCTAssertEqual(restored.decision(at:1), .skipped)
        XCTAssertEqual(commands, ["save", "restore"])
    }
    @MainActor
    func testMatchingQuotaHelpExplainsSessionAndManualRestart() {
        let ru = AccountPreview.matchingQuotaHelp(true)
        let en = AccountPreview.matchingQuotaHelp(false)
        XCTAssertTrue(ru.contains("после перезапуска пропадут"))
        XCTAssertTrue(ru.contains("не сохраняет ручные решения"))
        XCTAssertTrue(en.contains("lost on restart"))
        XCTAssertTrue(en.contains("does not save manual decisions"))
    }
    @MainActor
    func testReopenMatchingReadsOnlyOwnerState() async throws {
        let source = AccountConnection.LocalSource(kind: "csv", id: UUID().uuidString, dest: .youtube, partial: false)
        let id = UUID()
        var state = "paused", seconds = 100.0, reads = 0
        let api = try AccountConnection(port: 4317, transport: { _ in
            XCTFail("Reopening must not start a search")
            throw URLError(.badURL)
        }, ownerPipe: { action, data in
            reads += 1
            XCTAssertEqual(action.rawValue, "status")
            XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: data),
                           ["matching": "csv", "sourceId": source.id])
            let reply: [String: Any] = ["state": state, "id": id.uuidString, "targetId": "PL_ok",
                "stopRequested": true, "saved": 200, "remaining": 432,
                "expires": Date().addingTimeInterval(seconds).timeIntervalSince1970 * 1000]
            return (try JSONSerialization.data(withJSONObject: reply), 200)
        })
        let restored = try await api.restoreMatching(source, targets: ["PL_ok"])
        XCTAssertEqual(restored?.id, id)
        XCTAssertEqual(restored?.remaining, 432)
        for mode in ["changed", "expired", "busy", "unknown"] {
            state = mode == "busy" || mode == "unknown" ? mode : "paused"
            seconds = mode == "expired" ? -1 : 100
            do {
                _ = try await api.restoreMatching(source, targets: [mode == "changed" ? "PL_other" : "PL_ok"])
                XCTFail("Unexpected matching checkpoint")
            } catch let error as AccountConnection.Failure {
                XCTAssertEqual(error, mode == "busy" ? .busy : .malformed)
            }
        }
        XCTAssertEqual(reads, 5)
    }

    @MainActor
    func testMatchingPause() async throws {
        let id = UUID(), sourceID = UUID().uuidString
        let input = AccountConnection.LocalSource(kind: "csv", id: sourceID, dest: .youtube, partial: false)
        let snapshot: [String: Any] = ["id": id.uuidString, "source": "csv", "dest": "youtube",
            "sourceId": sourceID, "targetId": "PL_fixture", "status": "preparing", "processed": 201]
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self,
                                              from: JSONSerialization.data(withJSONObject: snapshot))
        var posts = 0
        let api = try AccountConnection(port: 4317, transport: { req in
            XCTAssertEqual(req.httpMethod, "POST")
            let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(req.httpBody))
            if req.url?.path.hasSuffix("/stop") == true {
                XCTAssertEqual(body, ["targetId": "PL_fixture", "phase": "matching"])
                let receipt: [String: Any] = ["id": id.uuidString, "stopRequested": true,
                    "saved": 200, "remaining": 432, "expires": 300000]
                return (try JSONSerialization.data(withJSONObject: receipt), 202)
            }
            posts += 1
            XCTAssertEqual(body["resumeId"], id.uuidString.lowercased())
            throw URLError(.timedOut)
        })
        let pause = try await api.cancelMatching(draft)
        XCTAssertTrue(pause.available(at: Date(timeIntervalSince1970: 1)))
        XCTAssertFalse(pause.available(at: Date(timeIntervalSince1970: 300)))
        XCTAssertEqual(pause.saved, 200)
        XCTAssertEqual(pause.remaining, 432)
        do {
            _ = try await api.preview(imported: input, target: draft.targetId, id: nil,
                                      resumeId: pause.id.uuidString.lowercased())
            XCTFail("Timeout must not start another search")
        } catch { XCTAssertEqual(posts, 1) }
    }

    @MainActor
    func testImportedReview() async throws {
        let id = UUID(), sourceID = UUID().uuidString
        let input = AccountConnection.LocalSource(kind: "chrome", id: sourceID, dest: .youtube, partial: true)
        let track = ["id": "A", "title": "Fixture", "artist": "Artist"]
        let rows = [1, 2].map { index -> [String: Any] in
            ["position": index, "originalPosition": index + 5, "status": "review", "source": track, "options": [track]]
        }
        let snapshot: [String: Any] = ["id": id.uuidString, "sourceId": sourceID, "source": "chrome",
            "targetId": "PL_fixture", "dest": "youtube", "importPartial": true, "revision": 0,
            "processed": 2, "total": 2, "rows": rows, "status": "ready"]
        let api = try AccountConnection(port: 4317, transport: { req in
            if req.url?.path.hasSuffix("/search") == true {
                let body = try JSONSerialization.jsonObject(with: XCTUnwrap(req.httpBody)) as? [String: Any]
                XCTAssertEqual(body?["query"] as? String, "Тест")
                XCTAssertEqual(body?["position"] as? Int, 2)
                return (Data(#"{"ids":["A"]}"#.utf8), 200)
            }
            XCTAssertEqual(req.httpMethod, "GET")
            return (try JSONSerialization.data(withJSONObject: snapshot), 200)
        })
        let draft = try await api.preview(imported: input, target: "PL_fixture", id: id)
        XCTAssertEqual(draft.importPartial, true)
        XCTAssertEqual(draft.rows?.compactMap(\.originalPosition), [6, 7])
        XCTAssertFalse(draft.supportedDirection)
        let result = try await api.searchImport(draft, position: 2, query: "Тест")
        XCTAssertEqual(result.1, ["A"])
    }

    @MainActor
    func testReadOnlyPreview() async throws {
        let id = UUID()
        let sp = String(repeating: "A", count: 22)
        let yt = "PL_fixture"
        var code = 202
        var snapshot: [String: Any] = ["id": id.uuidString, "source": "spotify", "dest": "youtube",
            "sourceId": sp, "targetId": yt, "status": "preparing", "processed": 0]
        let api = try AccountConnection(port: 4317, transport: { req in
            XCTAssertNil(req.url?.query)
            if req.httpMethod == "POST" {
                XCTAssertEqual(req.url?.path, "/api/preview")
                XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: XCTUnwrap(req.httpBody)),
                               ["source": "spotify", "dest": "youtube", "sourceId": sp, "targetId": yt])
            } else {
                XCTAssertEqual(req.httpMethod, "GET")
                XCTAssertEqual(req.url?.path, "/api/preview/" + id.uuidString.lowercased())
            }
            return (try JSONSerialization.data(withJSONObject: snapshot), code)
        }, open: { _ in XCTFail(); return false })
        let start = try await api.preview(source: .spotify, spotify: sp, youtube: yt)
        XCTAssertEqual(start.id, id)
        code = 200
        XCTAssertNil(start.matchingETA)
        snapshot["total"] = 10
        for done in [1, 5] {
            snapshot["processed"] = done
            snapshot["progress"] = ["phase": "matching", "done": done, "total": 10, "etaSeconds": 8] as [String: Any]
            let current = try await api.preview(source: .spotify, spotify: sp, youtube: yt, id: id)
            XCTAssertEqual(current.matchingETA, done == 5 ? 8 : nil)
        }
        snapshot["progress"] = nil
        snapshot["processed"] = 0
        snapshot["total"] = nil
        snapshot["status"] = "partial"
        snapshot["targetReceived"] = 2
        snapshot["targetExpected"] = 3
        let partial = try await api.preview(source: .spotify, spotify: sp, youtube: yt, id: id)
        XCTAssertEqual(partial.targetReceived, 2)
        XCTAssertEqual(partial.targetExpected, 3)
        let track = ["id": "A", "title": "Fixture", "artist": "Artist"]
        snapshot["status"] = "ready"
        snapshot["total"] = 2
        snapshot["processed"] = 2
        snapshot["rows"] = [1, 2].map { position -> [String: Any] in
            ["position": position, "status": "review", "source": track, "options": [track]]
        }
        let ready = try await api.preview(source: .spotify, spotify: sp, youtube: yt, id: id)
        XCTAssertEqual(ready.rows?.compactMap(\.position), [1, 2])
        XCTAssertEqual(ready.rows?.first?.options.first?.title, "Fixture")
        snapshot["id"] = UUID().uuidString
        let cases: [(Int, AccountConnection.Failure)] = [
            (200, .malformed), (401, .http(401)), (403, .forbidden), (404, .http(404)), (429, .retryAfter(60))
        ]
        for (status, failure) in cases {
            code = status
            if status != 200 { snapshot = ["error": "Rejected", "retryAfter": 60] }
            do { _ = try await api.preview(source: .spotify, spotify: sp, youtube: yt, id: id); XCTFail() }
            catch { XCTAssertEqual(error as? AccountConnection.Failure, failure) }
        }
    }
}

extension AccountPreviewTests {
    @MainActor
    func testPositionDecisionsAndConflictRefresh() async throws {
        let id = UUID()
        let path = "/api/preview/" + id.uuidString.lowercased()
        let sp = String(repeating: "A", count: 22)
        let rows = ["A", "B", "A"].enumerated().map { index, name -> [String: Any] in
            let track = ["id": name, "title": name, "artist": "Fixture"]
            return ["position": index + 1, "source": track, "options": [track], "status": "review"]
        }
        var calls: [String] = []
        var revision = 0
        var choices: [String: Any] = [:]
        let api = try AccountConnection(port: 4317, transport: { req in
            calls.append(req.httpMethod ?? "")
            if req.httpMethod == "POST" {
                XCTAssertEqual(req.url?.path, path + "/review")
                let data = try XCTUnwrap(req.httpBody)
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
                XCTAssertEqual(body["revision"] as? Int, revision)
                XCTAssertEqual(body["position"] as? Int, revision == 0 ? 1 : 3)
                revision += 1
                if revision == 2 {
                    XCTAssertTrue(body["candidateId"] is NSNull)
                    choices["2"] = NSNull()
                } else {
                    XCTAssertEqual(body["candidateId"] as? String, "A")
                    if revision >= 3 { return (Data(), 409) }
                    choices["0"] = "A"
                }
                return (try JSONEncoder().encode(["revision": revision]), 200)
            }
            XCTAssertEqual(req.url?.path, path)
            let review: [String: Any] = ["sequence": revision, "generation": 0, "choices": choices,
                                         "bulk": [], "reviewed": []]
            let snapshot: [String: Any] = ["id": id.uuidString, "source": "spotify", "dest": "youtube",
                "sourceId": sp, "targetId": "PL_fixture", "status": "ready", "processed": 3,
                "total": 3, "rows": rows, "revision": revision, "review": review]
            return (try JSONSerialization.data(withJSONObject: snapshot), 200)
        }, open: { _ in XCTFail(); return false })
        let start = try await api.preview(source: .spotify, spotify: sp, youtube: "PL_fixture", id: id)
        do { _ = try await api.decide(start, position: 2, candidateID: "A"); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .malformed) }
        let (first, conflict) = try await api.decide(start, position: 1, candidateID: "A")
        XCTAssertFalse(conflict)
        XCTAssertNil(first.decision(at: 3))
        let (third, _) = try await api.decide(first, position: 3, candidateID: nil)
        XCTAssertEqual(third.decision(at: 3), .skipped)
        let (latest, stale) = try await api.decide(third, position: 3, candidateID: "A")
        XCTAssertTrue(stale)
        XCTAssertEqual(latest.revision, 3)
        XCTAssertEqual(latest.decision(at: 1), .selected("A"))
        XCTAssertNil(latest.decision(at: 2))
        XCTAssertEqual(latest.decision(at: 3), .skipped)
        XCTAssertEqual(calls, ["GET", "POST", "GET", "POST", "GET", "POST", "GET"])
    }
}

extension AccountPreviewTests {
    @MainActor
    func testConfirmedTransferNeverReplaysAfterTimeout() async throws {
        try await checkTransfer(reverse: false)
    }

    @MainActor
    func testSpotifyTargetRequiresPremiumAndNeverReplays() async throws {
        try await checkTransfer(reverse: true)
    }

    @MainActor
    func testConfirmedImportWithoutSpotify() async throws {
        for kind in ["csv", "chrome"] { try await checkTransfer(reverse: false, kind: kind) }
    }

    @MainActor
    private func checkTransfer(reverse: Bool, kind: String? = nil) async throws {
        let id = UUID()
        let sp = String(repeating: "A", count: 22)
        let source: AccountConnection.Service = reverse ? .youtube : .spotify
        let target = reverse ? sp : "PL_fixture"
        let candidate = reverse ? String(repeating: "C", count: 22) : "candidate"
        let track = ["id": candidate, "title": "Fixture", "artist": "Artist"]
        let rows = (1...3).map { i -> [String: Any] in
            ["position": i, "source": track, "status": "review", "options": [track]]
        }
        let choices: [String: Any] = ["0": candidate, "1": NSNull(), "2": candidate]
        let review: [String: Any] = ["generation": 0, "sequence": 3, "choices": choices, "reviewed": [], "bulk": []]
        var snapshot: [String: Any] = ["id": id.uuidString, "source": source.rawValue, "dest": reverse ? "spotify" : "youtube",
            "sourceId": reverse ? "PL_fixture" : sp, "targetId": target, "processed": 3, "total": 3, "status": "ready",
            "revision": 3, "review": review, "rows": rows]
        var code = 403
        var calls: [String] = []
        let api = try AccountConnection(port: 4317, transport: { request in
            let action = try XCTUnwrap(request.url?.lastPathComponent)
            if request.httpMethod == "GET" { return (try JSONSerialization.data(withJSONObject: snapshot), 200) }
            calls.append(action)
            let body = try XCTUnwrap(request.httpBody)
            let data = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
            XCTAssertEqual(data["targetId"] as? String, target)
            XCTAssertEqual(data["revision"] as? Int, 3)
            if action == "stop" {
                XCTAssertEqual(data.count, 2)
                return (try JSONSerialization.data(withJSONObject: ["id": id.uuidString, "stopRequested": true] as [String: Any]), 202)
            }
            XCTAssertEqual(data["confirmed"] as? Bool, true)
            if action == "apply" {
                if code == 200 { throw URLError(.timedOut) }
                return (try JSONSerialization.data(withJSONObject: ["id": snapshot["id"]!, "revision": 3]), 202)
            }
            if code == 403 { return (Data(#"{"error":"Spotify Premium не подтверждён."}"#.utf8), code) }
            if code != 200 { return (Data(#"{"error":"Rejected","retryAfter":60}"#.utf8), code) }
            let counts = ["revision": 3, "selected": 2, "unique": 1, "skipped": 1]
            return (try JSONEncoder().encode(counts), code)
        }, open: { _ in XCTFail(); return false })
        let localID = UUID().uuidString
        if let kind {
            snapshot["source"] = kind
            snapshot["sourceId"] = localID
            snapshot["importPartial"] = false
            snapshot["sourceExpected"] = 3
        }
        @MainActor func read(_ key: UUID) async throws -> AccountConnection.Preview {
            if let kind {
                let input = AccountConnection.LocalSource(kind: kind, id: localID, dest: .youtube, partial: false)
                return try await api.preview(imported: input, target: target, id: key)
            }
            return try await api.preview(source: source, spotify: sp, youtube: "PL_fixture", id: key)
        }
        let draft = try await read(id)
        do { _ = try await api.preflight(draft); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .premiumUnverified) }
        XCTAssertEqual(calls, ["preflight"])
        calls.removeAll()
        code = 409
        for failure in [AccountConnection.Failure.busy, .retryAfter(60)] {
            do { _ = try await api.preflight(draft); XCTFail() }
            catch { XCTAssertEqual(error as? AccountConnection.Failure, failure) }
            code = 429
        }
        code = 200
        let plan = try await api.preflight(draft)
        XCTAssertEqual(plan.unique, 1)
        XCTAssertTrue(YouTubeGuide.estimate(unique: plan.unique, ru: false).contains("up to 50 units"))
        XCTAssertEqual(plan.target, target)
        XCTAssertEqual(plan.destination, reverse ? "spotify" : "youtube")
        for failure in [AccountConnection.Failure.offline, .busy] {
            do { try await plan.submit(); XCTFail() }
            catch { XCTAssertEqual(error as? AccountConnection.Failure, failure) }
        }
        XCTAssertEqual(calls, ["preflight", "preflight", "preflight", "apply"])
        // A separate draft receives a valid 202 receipt.
        let second = UUID()
        snapshot["id"] = second.uuidString
        let fresh = try await read(second)
        let confirmed = try await api.preflight(fresh)
        code = 202
        try await confirmed.submit()
        snapshot["id"] = id.uuidString
        snapshot["status"] = "applying"
        snapshot["transfer"] = ["status": "applying"]
        snapshot["writeProgress"] = ["attempted": 1, "responded": 0]
        let active = try await read(id)
        XCTAssertEqual(active.transfer?.active, true)
        XCTAssertNil(active.selectedIDs)
        try await api.stopTransfer(active)
        snapshot["stopRequested"] = true
        let draining = try await read(id)
        do { try await api.stopTransfer(draining); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .busy) }
        snapshot["stopRequested"] = false
        snapshot["status"] = "done"
        snapshot["transfer"] = ["status": "done", "added": 1] as [String: Any]
        let done = try await read(id)
        XCTAssertEqual(done.transfer?.added, 1)
        XCTAssertEqual(calls.suffix(3), ["preflight", "apply", "stop"])
    }
}

extension AccountPreviewTests {
    @MainActor
    func testReadOnlyVerificationAfterRestart() async throws {
        try await checkReport("PL_fixture")
        try await checkReport(String(repeating: "A", count: 22))
    }

    @MainActor
    private func checkReport(_ playlist: String) async throws {
        let id = UUID()
        var calls = 0
        var missing = ["B", "C"]
        var status = 409
        var target = "PL_other"
        let api = try AccountConnection(port: 4317, transport: { request in
            calls += 1
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/api/preview/" + id.uuidString.lowercased() + "/verify")
            let body = try XCTUnwrap(request.httpBody)
            XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: body), ["targetId": playlist])
            if status == 0 { throw URLError(.timedOut) }
            let rows: [[String: Any]] = [
                ["position": 1, "candidateId": "A", "outcome": "added"],
                ["position": 2, "candidateId": "B", "outcome": "unverified"],
                ["position": 3, "candidateId": "A", "outcome": "duplicate"],
                ["position": 4, "candidateId": NSNull(), "outcome": "skipped"],
                ["position": 5, "candidateId": "C", "outcome": "notSent"]
            ]
            let result: [String: Any] = ["id": id.uuidString, "targetId": target, "selected": 3,
                "saved": ["status": "partial", "added": 1, "already": 0, "skipped": 1, "duplicate": 1,
                          "unverified": 1, "notSent": 1, "rows": rows] as [String: Any],
                "accounts": "must not export",
                "missing": missing, "unverified": ["B"]]
            return (try JSONSerialization.data(withJSONObject: result), status)
        }, open: { _ in XCTFail(); return false })
        let cases: [(Int, AccountConnection.Failure)] = [(409, .busy), (0, .offline), (403, .forbidden), (200, .malformed)]
        for (index, item) in cases.enumerated() {
            status = item.0
            do { _ = try await api.verify(id: id, target: playlist); XCTFail() }
            catch { XCTAssertEqual(error as? AccountConnection.Failure, item.1) }
            XCTAssertEqual(calls, index + 1)
        }
        target = playlist
        let report = try await api.verify(id: id, target: target)
        XCTAssertEqual(report.saved.status, .partial)
        XCTAssertEqual(report.saved.added, 1)
        XCTAssertNil(report.saved.failed)
        let exported = try JSONEncoder().encode(report)
        let copy = try JSONDecoder().decode(AccountConnection.Verification.self, from: exported)
        XCTAssertEqual(copy.saved.rows.map(\.candidateId), ["A", "B", "A", nil, "C"])
        XCTAssertEqual(copy.saved.rows.map(\.outcome), [.added, .unverified, .duplicate, .skipped, .notSent])
        XCTAssertEqual(ReportRowFilter.all.rows(copy.saved.rows).map(\.position), [1, 2, 3, 4, 5])
        XCTAssertEqual(ReportRowFilter.attention.rows(copy.saved.rows).map(\.position), [2])
        XCTAssertEqual(ReportRowFilter.skipped.rows(copy.saved.rows).map(\.position), [4])
        XCTAssertEqual(ReportRowFilter.notSent.rows(copy.saved.rows).map(\.position), [5])
        XCTAssertFalse(String(decoding: exported, as: UTF8.self).contains("accounts"))
        XCTAssertEqual(report.missing, ["B", "C"])
        XCTAssertEqual(report.unverified, ["B"])
        XCTAssertEqual(calls, 5)
        let plan = try await api.prepareContinuation(report)
        XCTAssertEqual(plan.map(\.position), [5])
        XCTAssertEqual(plan.compactMap(\.candidateId), ["C"])
        // C appeared after confirmation. A was previously added but is no longer visible.
        missing = ["A", "B"]
        do { _ = try await api.prepareContinuation(report); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .busy) }
        let changed = try await api.verify(id: id, target: playlist)
        XCTAssertTrue(changed.missingUnsent.isEmpty)
        status = 429
        do { _ = try await api.prepareContinuation(report); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .http(429)) }
        XCTAssertEqual(calls, 9)

        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: exported) as? [String: Any])
        var saved = try XCTUnwrap(json["saved"] as? [String: Any])
        var rows = try XCTUnwrap(saved["rows"] as? [[String: Any]])
        rows[4]["continuation"] = "intent"
        saved["rows"] = rows
        saved["successor"] = ["id": UUID().uuidString, "intent": 1, "accepted": 0,
                              "uncertain": 0, "notSent": 0] as [String: Any]
        json["saved"] = saved
        json["unverified"] = ["B", "C"]
        let pending = try JSONDecoder().decode(AccountConnection.Verification.self,
            from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(pending.saved.rows[4].outcome, .notSent)
        XCTAssertEqual(pending.saved.rows[4].continuation, .intent)
        XCTAssertEqual(ReportRowFilter.attention.rows(pending.saved.rows).map(\.position), [2, 5])
        XCTAssertTrue(ReportRowFilter.notSent.rows(pending.saved.rows).isEmpty)
        rows[4]["continuation"] = "uncertain"
        saved["rows"] = rows; json["saved"] = saved
        let uncertain = try JSONDecoder().decode(AccountConnection.Verification.self,
            from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(ReportRowFilter.attention.rows(uncertain.saved.rows).map(\.position), [2, 5])
        XCTAssertTrue(ReportRowFilter.notSent.rows(uncertain.saved.rows).isEmpty)
        rows[4]["continuation"] = "accepted"
        saved["rows"] = rows; json["saved"] = saved
        let accepted = try JSONDecoder().decode(AccountConnection.Verification.self,
            from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(ReportRowFilter.attention.rows(accepted.saved.rows).map(\.position), [2])
        XCTAssertTrue(ReportRowFilter.notSent.rows(accepted.saved.rows).isEmpty)
        rows[4]["continuation"] = "notSent"
        saved["rows"] = rows; json["saved"] = saved
        let unsent = try JSONDecoder().decode(AccountConnection.Verification.self,
            from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(ReportRowFilter.notSent.rows(unsent.saved.rows).map(\.position), [5])
        XCTAssertEqual(pending.saved.successor?.intent, 1)
        XCTAssertTrue(pending.missingUnsent.isEmpty)
        let encoded = try JSONEncoder().encode(pending)
        XCTAssertEqual(try JSONDecoder().decode(AccountConnection.Verification.self, from: encoded), pending)
    }
}
