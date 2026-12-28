import Foundation
import XCTest
@testable import Potok

final class DemoProcessTests: XCTestCase {
    @MainActor
    func testFixtureReadinessTimeoutAndIdleStop() async throws {
        for ready in [true, false] {
            let input = Pipe()
            defer { try? input.fileHandleForWriting.close() }
            var idle = false
            var profile: URL?
            let engine = DemoEngine { config in
                profile = config.profile
                let child = try DemoProcess(config: config, fixtureInput: input) { idle }
                let port = ready ? 4578 : 4579
                let line = "Поток · http://127.0.0.1:\(port)\n"
                try input.fileHandleForWriting.write(contentsOf: Data(line.utf8))
                return child
            }
            do {
                try await engine.start(port: 4578, timeout: ready ? .seconds(3) : .milliseconds(150)) { request in
                    XCTAssertTrue(ready)
                    XCTAssertEqual(request.url?.host, "127.0.0.1")
                    let json = #"{"version":"1","accounts":{"spotify":{"name":"Demo"},"youtube":{"name":"Demo"}}}"#
                    return (Data(json.utf8), 200)
                }
                XCTAssertTrue(ready)
            } catch DemoEngine.Failure.timeout {
                XCTAssertFalse(ready)
            }
            let path = try XCTUnwrap(profile).path
            XCTAssertFalse(try engine.stop())
            XCTAssertTrue(FileManager.default.fileExists(atPath: path))
            idle = true
            for _ in 0..<100 {
                if try engine.stop() { break }
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertTrue(try engine.stop())
            XCTAssertFalse(FileManager.default.fileExists(atPath: path))
        }
    }
}
