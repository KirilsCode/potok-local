#if DEBUG
import Foundation
import XCTest
@testable import Potok

final class DeveloperDemoTests: XCTestCase {
    // From native/ with trusted Homebrew Node 22+ at /opt/homebrew/bin/node:
    // POTOK_TEST_NODE=1 swift test --filter DeveloperDemoTests
    @MainActor
    func testCheckoutDemo() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["POTOK_TEST_NODE"] == "1")
        let port = UInt16.random(in: 49152...65535)
        var profile: URL?
        var idle = false
        let engine = DemoEngine { config in
            XCTAssertEqual(config.origin, "http://127.0.0.1:\(port)")
            XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: config.profile.path).isEmpty)
            XCTAssertEqual(config.environment, ["PORT": String(port), "POTOK_DATA_DIR": config.profile.path])
            profile = config.profile
            return try DemoProcess(developerDemo: config) { idle }
        }
        var failure: Error?
        do {
            try await engine.start(port: port)
            let api = try DemoAPI(port: Int(port))
            let status = try await api.status(language: .en)
            XCTAssertEqual(status.accounts.spotify.name, "Demo library")
            XCTAssertEqual(status.accounts.youtube.name, "Demo library")
            for provider in [DemoAPI.Provider.spotify, .youtube] {
                let playlists = try await api.playlists(provider)
                XCTAssertFalse(playlists.isEmpty)
            }
            var draft = try await api.preview(source: .youtube, sourceId: "yt-night",
                                              dest: .spotify, targetId: "sp-city")
            for _ in 0..<100 where draft.status == "preparing" {
                try await Task.sleep(for: .milliseconds(50))
                draft = try await api.snapshot(draft.id)
            }
            XCTAssertEqual(draft.status, "ready")
            let title = try XCTUnwrap(draft.rows?[1].source.title)
            let found = try await api.search(draft, at: 0, query: title)
            let option = try XCTUnwrap(found.first?.id)
            draft = try await api.snapshot(draft.id)
            XCTAssertTrue(draft.rows?[0].options.contains { $0.id == option } == true)
            _ = try await api.decide(draft, at: 0, optionID: option)
            do {
                _ = try await api.decide(draft, at: 0, optionID: nil)
                XCTFail("Stale sequence accepted")
            } catch DemoAPI.Failure.conflict(_) {}
            let refreshed = try await api.snapshot(draft.id)
            XCTAssertEqual(refreshed.review?.choices, ["0": option])
            _ = try await api.decide(refreshed, at: 1, optionID: nil)
            let finalDraft = try await api.snapshot(draft.id)
            XCTAssertEqual(finalDraft.review?.choices, ["0": option, "1": nil])
        } catch {
            failure = error
        }

        // Fresh profile, no schedules or writes, only demo draft requests, no playlist writes.
        idle = true
        for _ in 0..<100 {
            if try engine.stop() { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(try engine.stop())
        if let profile { XCTAssertFalse(FileManager.default.fileExists(atPath: profile.path)) }
        if let failure { throw failure }
    }
}
#endif
