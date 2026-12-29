import Foundation
import XCTest
@testable import Potok

final class DemoReportTests: XCTestCase {
    func testPositionsAndExport() throws {
        let track = DemoDraft.Track(id: "A", title: "Test", artist: "Artist", unavailable: false)
        let row = DemoDraft.Row(source: track, status: "matched", match: track, options: [], error: nil)
        var draft = DemoDraft(id: UUID(), status: "partial", processed: 6, total: 6, error: nil,
                              rows: Array(repeating: row, count: 6), reviewGeneration: 1, review: nil)
        XCTAssertNil(DemoReport(draft))
        draft.outcomes = ["existing", "missing", "skipped", "searchFailed", "unverified", "unverified"]
        draft.choices = ["5": "B"]
        draft.events = [.init(id: "B", error: "private detail", requestedIds: nil)]
        let report = try XCTUnwrap(DemoReport(draft))
        XCTAssertEqual(report.tracks.map { $0.position }, Array(1...6))
        XCTAssertEqual(report.tracks.map { $0.result },
                       ["existing", "missing", "skipped", "searchFailed", "unverified", "writeError"])
        let json = try JSONEncoder().encode(report)
        XCTAssertFalse(String(decoding: json, as: UTF8.self).contains("private detail"))
    }
}
