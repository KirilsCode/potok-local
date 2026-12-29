import XCTest
@testable import Potok

final class ManualSpotifyPlanTests: XCTestCase {
    func testManualReviewIsBoundToPlaylistAndStableIDs() throws {
        let id = String(repeating: "A", count: 22)
        let path = "https://open.spotify.com/playlist/" + id
        let target = try XCTUnwrap(ManualSpotifyPlan.playlist(path + "?si=fixture"))
        XCTAssertEqual(target.absoluteString, path)
        XCTAssertNil(ManualSpotifyPlan.playlist(path + "/other"))
        XCTAssertNil(ManualSpotifyPlan.playlist("https://open.spotify.com.example/playlist/" + id))
        var plan = ManualSpotifyPlan(target: target)
        let first = ManualSpotifyPlan.Item(id: 1, title: "A/B ?#", artist: "Test", spotifyID: nil, youtubeID: "abcdefghijk", unavailable: false)
        let repeated = ManualSpotifyPlan.Item(id: 3, title: "A", artist: "Test", spotifyID: nil, youtubeID: "abcdefghijk", unavailable: false)
        let second = ManualSpotifyPlan.Item(id: 2, title: "A", artist: "Test", spotifyID: id, youtubeID: nil, unavailable: false)
        XCTAssertEqual(first.link?.absoluteString, "https://open.spotify.com/search/A%2FB%20%3F%23%20Test")
        XCTAssertEqual(second.link?.absoluteString, "https://open.spotify.com/track/" + id)
        plan[first] = .pending
        XCTAssertEqual(plan[repeated], .pending)
        XCTAssertEqual(plan[second], .uncertain)
        plan[second] = .missing
        XCTAssertEqual(plan[second], .missing)
        let other = try XCTUnwrap(ManualSpotifyPlan.playlist(path.replacingOccurrences(of: id, with: String(repeating: "B", count: 22))))
        XCTAssertEqual(ManualSpotifyPlan(target: other)[first], .uncertain)
    }
}
