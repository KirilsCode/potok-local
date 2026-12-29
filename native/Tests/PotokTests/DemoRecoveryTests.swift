import Foundation
import XCTest
@testable import Potok

final class DemoRecoveryTests: XCTestCase {
    @MainActor
    func testStopVerifyAndRetryOnlyMissingInSameTarget() async throws {
        let id = UUID()
        let options = ["a", "b", "c"].map { DemoDraft.Track(id: $0, title: $0, artist: "P", unavailable: false) }
        let rows = options.map { DemoDraft.Row(source: $0, status: "matched", match: $0, options: [$0], error: nil) }
        var actions: [String] = []
        var status = "ready"
        var outcomes: [String]?
        var target = "yt-night"
        let model = DemoReviewModel { request in
            let url = try XCTUnwrap(request.url)
            XCTAssertEqual(url.query, "demo=1")
            let post = request.httpMethod == "POST"
            if post {
                actions.append(url.lastPathComponent)
                switch url.lastPathComponent {
                case "drafts": break
                case "stop":
                    status = "partial"
                    outcomes = ["added", "unverified", "unverified"]
                case "verify":
                    outcomes = ["added", "added", "unverified"]
                case "apply":
                    if status == "ready" {
                        status = "applying"
                    } else {
                        let payload = try JSONDecoder().decode([String: [Int]].self, from: XCTUnwrap(request.httpBody))
                        XCTAssertEqual(payload, ["retry": [2]])
                        status = "done"
                        outcomes = ["added", "added", "added"]
                    }
                default: XCTFail("Unexpected control request")
                }
            }
            var draft = DemoDraft(id: id, status: status, processed: 3, total: 3, error: nil,
                                  rows: status == "applying" ? nil : rows, reviewGeneration: 1, review: nil)
            draft.targetId = target
            draft.outcomes = outcomes
            draft.added = outcomes?.filter { $0 == "added" }.count
            return (try JSONEncoder().encode(draft), post ? 202 : 200)
        }
        let input = DemoSelection()
        await model.load(input)
        let transfer = Task { await model.apply() }
        for _ in 0..<100 where model.action != .stop { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(model.action, .stop)
        await model.perform(.stop)
        await transfer.value
        XCTAssertEqual(model.action, .verify)
        await model.perform(.retry)
        await model.perform(.verify)
        XCTAssertEqual(model.draft?.added, 2)
        XCTAssertEqual(model.action, .retry)
        target = "other"
        await model.perform(.retry)
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(actions, ["drafts", "apply", "stop", "verify"])
        target = "yt-night"
        await model.load(input)
        await model.perform(.verify)
        await model.perform(.retry)
        await model.perform(.retry)
        XCTAssertEqual(actions, ["drafts", "apply", "stop", "verify", "verify", "apply"])
        XCTAssertEqual(model.draft?.added, 3)
        XCTAssertNil(model.action)
    }

    @MainActor
    func testResumeOnlyWhenAllowed() async {
        let id = UUID()
        var allowed = false
        var resumed = false
        let model = DemoReviewModel { request in
            if request.url?.lastPathComponent == "resume" { resumed = true }
            var draft = DemoDraft(id: id, status: resumed ? "ready" : "paused", processed: 0,
                                  total: 0, error: nil, rows: [], reviewGeneration: 0, review: nil)
            draft.targetId = "yt-night"
            draft.canResume = allowed
            return (try JSONEncoder().encode(draft), request.httpMethod == "GET" ? 200 : 202)
        }
        await model.load(DemoSelection())
        await model.perform(.resume)
        XCTAssertFalse(resumed)
        allowed = true
        await model.load(DemoSelection())
        XCTAssertEqual(model.action, .resume)
        await model.perform(.resume)
        XCTAssertEqual(model.draft?.status, "ready")
        XCTAssertNil(model.action)
    }
}
