import XCTest
@testable import Potok

final class AccountPreviewTests: XCTestCase {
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
