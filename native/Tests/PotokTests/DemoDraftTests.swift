import Foundation
import XCTest
@testable import Potok

final class DemoDraftTests: XCTestCase {
    func testRepeatedPositionsAndReviewPayload() async throws {
        let id = UUID()
        let path = "http://127.0.0.1:4578/api/drafts/\(id.uuidString.lowercased())"
        let json = """
        {"id":"\(id)","status":"ready","processed":3,"total":3,"reviewGeneration":2,
         "review":{"generation":2,"sequence":4,"choices":{"0":"x"},"reviewed":[],"bulk":[]},
         "rows":[
          {"source":{"id":"A","title":"One","artist":"P"},"status":"matched","options":[{"id":"x","title":"One","artist":"P"}]},
          {"source":{"id":"B","title":"Two","artist":"Q"},"status":"existing","options":[]},
          {"source":{"id":"A","title":"One","artist":"P"},"status":"matched","options":[]}]}
        """
        let api = try DemoAPI(port: 4578) { request in
            if request.httpMethod == "GET" {
                XCTAssertEqual(request.url?.absoluteString, path + "?demo=1")
                return (Data(json.utf8), 200)
            }
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.absoluteString, path + "/review?demo=1")
            let data = try XCTUnwrap(request.httpBody)
            let sent = try JSONDecoder().decode(DemoDraft.Review.self, from: data)
            XCTAssertEqual(sent.generation, 2)
            XCTAssertEqual(sent.sequence, 5)
            XCTAssertEqual(sent.position, 2)
            XCTAssertEqual(sent.choices, ["0": "x", "2": nil])
            return (Data(#"{"sequence":5}"#.utf8), 200)
        }
        let draft = try await api.snapshot(id)
        let rows = try XCTUnwrap(draft.rows)
        XCTAssertEqual(rows.compactMap { $0.source.id }, ["A", "B", "A"])
        XCTAssertEqual(rows.map { $0.status }, ["matched", "existing", "matched"])
        XCTAssertThrowsError(try draft.deciding(at: 2, optionID: "x"))
        XCTAssertThrowsError(try draft.deciding(at: -1, optionID: nil))
        let saved = try await api.decide(draft, at: 2, optionID: nil)
        XCTAssertEqual(saved.choices.count, 2)
        XCTAssertEqual(draft.review?.sequence, 4)
    }

    func testMalformedSnapshot() async throws {
        let api = try DemoAPI(port: 4578) { _ in (Data("{}".utf8), 200) }
        do {
            _ = try await api.snapshot(UUID())
            XCTFail("Missing draft fields")
        } catch DemoAPI.Failure.invalidResponse {}
    }
}
