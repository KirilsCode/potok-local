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
