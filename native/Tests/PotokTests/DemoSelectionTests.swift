import XCTest
@testable import Potok

final class DemoSelectionTests: XCTestCase {
    func testSwapKeepsSelectionsWithTheirServices() {
        var selection = DemoSelection()
        XCTAssertTrue(selection.spotifyFirst)
        XCTAssertEqual(selection.sourceID, "sp-slow")
        XCTAssertEqual(selection.destinationID, "yt-night")

        selection.sourceID = "sp-city"
        selection.destinationID = "yt-sunday"
        selection.swapDirection()
        XCTAssertFalse(selection.spotifyFirst)
        XCTAssertEqual(selection.sourceID, "yt-sunday")
        XCTAssertEqual(selection.destinationID, "sp-city")

        selection.sourceID = "yt-city"
        selection.swapDirection()
        XCTAssertTrue(selection.spotifyFirst)
        XCTAssertEqual(selection.sourceID, "sp-city")
        XCTAssertEqual(selection.destinationID, "yt-city")
    }
}
