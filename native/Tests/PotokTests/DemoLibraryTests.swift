import Foundation
import XCTest
@testable import Potok

final class DemoLibraryTests: XCTestCase {
    @MainActor
    func testOfflineSelectionSurvivesSwapFailureAndRetry() async {
        let library = DemoLibrary()
        await library.refresh(port: nil, language: .ru) { _ in
            XCTFail("Offline mode must not contact the server")
            throw URLError(.cannotConnectToHost)
        }
        guard case .loaded(let local) = library.spotify else { return XCTFail() }
        XCTAssertEqual(local.first?.name, "Тихий час")
        library.selection.sourceID = "sp-city"
        library.selection.destinationID = "yt-sunday"
        library.selection.swapDirection()

        await library.refresh(port: 4317, language: .en) { request in
            if request.url?.query?.contains("provider=spotify") == true {
                throw URLError(.timedOut)
            }
            return (Data("[]".utf8), 200)
        }
        guard case .failed = library.spotify, case .loaded(let empty) = library.youtube else {
            return XCTFail("Failure and empty library must be distinct")
        }
        XCTAssertTrue(empty.isEmpty)

        await library.refresh(port: 4317, language: .en) { request in
            let spotify = request.url?.query?.contains("provider=spotify") == true
            let json = spotify
                ? #"[{"id":"sp-night","name":"Night","count":8},{"id":"sp-city","name":"City","count":6}]"#
                : #"[{"id":"yt-city","name":"City","count":5},{"id":"yt-sunday","name":"Sunday","count":5}]"#
            return (Data(json.utf8), 200)
        }
        guard case .loaded(let rows) = library.youtube else { return XCTFail() }
        XCTAssertEqual(rows.last?.name, "Sunday")
        XCTAssertEqual(library.selection.sourceID, "yt-sunday")
        XCTAssertEqual(library.selection.destinationID, "sp-city")
    }

    @MainActor
    func testMissingSelectionFallsBackToFirstAvailableID() async {
        let library = DemoLibrary()
        await library.refresh(port: 4317, language: .ru) { request in
            let id = request.url?.query?.contains("provider=spotify") == true ? "sp-city" : "yt-city"
            return (Data("[{\"id\":\"\(id)\",\"name\":\"City\",\"count\":5}]".utf8), 200)
        }
        XCTAssertEqual(library.selection.sourceID, "sp-city")
        XCTAssertEqual(library.selection.destinationID, "yt-city")
    }
}
