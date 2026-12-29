import Foundation
import XCTest
@testable import Potok

final class DemoProcessTests: XCTestCase {
    @MainActor
    func testReadinessWhileAnotherChildIsSilent() async throws {
        let silentInput = Pipe()
        let activeInput = Pipe()
        let config = DemoLaunch(profile: FileManager.default.temporaryDirectory, port: 4578)
        let silent = try DemoProcess(config: config, fixtureInput: silentInput) { true }
        defer {
            try? silentInput.fileHandleForWriting.close()
            _ = silent.stopIfIdle()
        }
        // Let the first child's readers wait on empty pipes before starting the second.
        try await Task.sleep(for: .milliseconds(100))
        let active = try DemoProcess(config: config, fixtureInput: activeInput) { true }
        defer {
            try? activeInput.fileHandleForWriting.close()
            _ = active.stopIfIdle()
        }
        let line = "Поток · \(config.origin)"
        let bytes = Data((line + "\n").utf8)
        try activeInput.fileHandleForWriting.write(contentsOf: bytes.prefix(1))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNil(active.readyLine)
        try activeInput.fileHandleForWriting.write(contentsOf: bytes.dropFirst())
        let deadline = ContinuousClock.now + .seconds(3)
        while active.readyLine == nil && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertFalse(active.exited)
        XCTAssertFalse(silent.exited)
        XCTAssertNil(silent.readyLine)
        XCTAssertEqual(active.readyLine, line)
    }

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
