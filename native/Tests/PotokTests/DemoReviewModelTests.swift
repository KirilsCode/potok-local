import Foundation
import XCTest
@testable import Potok

final class DemoReviewModelTests: XCTestCase {
    @MainActor
    func testRepeatedRowsAndConflictReload() async throws {
        let id = UUID()
        let option = DemoDraft.Track(id: "x", title: "One", artist: "P", unavailable: false)
        let rows = ["A", "B", "A"].map { key in
            DemoDraft.Row(source: .init(id: key, title: key, artist: "P", unavailable: false),
                          status: "review", match: nil, options: [option], error: nil)
        }
        var saved = DemoDraft(id: id, status: "ready", processed: 3, total: 3,
                              error: nil, rows: rows, reviewGeneration: 0, review: nil)
        var posts = 0
        var reads = 0
        let model = DemoReviewModel { request in
            let url = try XCTUnwrap(request.url)
            XCTAssertEqual(url.query, "demo=1")
            if url.path == "/api/drafts" {
                let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
                XCTAssertEqual(body["source"], "youtube")
                XCTAssertEqual(body["targetId"], "sp-slow")
                let preparing = DemoDraft(id: id, status: "preparing", processed: 0, total: nil,
                                          error: nil, rows: nil, reviewGeneration: 0, review: nil)
                return (try JSONEncoder().encode(preparing), 202)
            }
            if request.httpMethod == "GET" {
                reads += 1
                if reads == 3 { throw URLError(.notConnectedToInternet) }
                return (try JSONEncoder().encode(saved), 200)
            }
            posts += 1
            if posts == 3 {
                saved.review?.sequence = 3
                return (Data(), 409)
            }
            let review = try JSONDecoder().decode(DemoDraft.Review.self, from: XCTUnwrap(request.httpBody))
            XCTAssertEqual(review.sequence, posts)
            saved.review = review
            return (try JSONEncoder().encode(["sequence": review.sequence]), 200)
        }
        var input = DemoSelection()
        input.swapDirection()
        await model.load(input)
        XCTAssertEqual(model.phase, .ready)
        await model.decide(0, optionID: "x")
        await model.decide(2, optionID: nil)
        XCTAssertEqual(saved.review?.choices, ["0": "x", "2": nil])
        await model.decide(0, optionID: nil)
        XCTAssertEqual(model.phase, .conflict)
        XCTAssertEqual(model.draft?.review?.sequence, 3)
        XCTAssertEqual(posts, 3)
        await model.load(input)
        XCTAssertEqual(model.phase, .failed)
        XCTAssertFalse(model.canEdit)
        await model.load(input)
        XCTAssertEqual(model.phase, .ready)
        XCTAssertEqual(model.draft?.rows?.compactMap { $0.source.id }, ["A", "B", "A"])
        XCTAssertEqual(model.draft?.review?.choices, ["0": "x", "2": nil])
    }
}
