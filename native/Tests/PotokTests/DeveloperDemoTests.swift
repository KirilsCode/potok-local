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
        } catch {
            failure = error
        }

        // Fresh profile, no schedules or writes, all read-only requests finished.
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
