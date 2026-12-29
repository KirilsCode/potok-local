import Combine
import Foundation
import XCTest
@testable import Potok

@MainActor
private final class FakeChild: DemoChild {
    var readyLine: String?
    var exited = false
    var portConflict = false
    var idle: Bool?
    var stops = 0

    func stopIfIdle() -> Bool {
        guard idle == true else { return false }
        stops += 1
        exited = true
        return true
    }
}

final class DemoEngineTests: XCTestCase {
    @MainActor
    func testReadyAndOnlyStopOwnedIdleChild() async throws {
        let child = FakeChild()
        var profile: URL?
        let engine = DemoEngine { config in
            profile = config.profile
            XCTAssertEqual(config.executable.path, "/opt/homebrew/bin/node")
            XCTAssertEqual(config.arguments, ["server.mjs"])
            XCTAssertEqual(config.environment, ["PORT": "4578", "POTOK_DATA_DIR": config.profile.path])
            XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: config.profile.path).isEmpty)
            child.readyLine = "Поток · http://127.0.0.1:4578"
            return child
        }
        try await engine.start(port: 4578) { request in
            XCTAssertEqual(request.url?.absoluteString, "http://127.0.0.1:4578/api/status?demo=1")
            let json = #"{"version":"1","accounts":{"spotify":{"name":"Demo"},"youtube":{"name":"Demo"}}}"#
            return (Data(json.utf8), 200)
        }
        let path = try XCTUnwrap(profile).path
        XCTAssertFalse(try engine.stop())
        child.idle = false
        XCTAssertFalse(try engine.stop())
        XCTAssertEqual(child.stops, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: path))
        child.idle = true
        XCTAssertTrue(try engine.stop())
        XCTAssertTrue(try engine.stop())
        XCTAssertEqual(child.stops, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path))
    }

    @MainActor
    func testConflictAndWrongPortNeverProbeOrKillListener() async throws {
        for conflict in [true, false] {
            let child = FakeChild()
            child.portConflict = conflict
            child.exited = conflict
            child.readyLine = "Поток · http://127.0.0.1:4579"
            let engine = DemoEngine { _ in child }
            do {
                try await engine.start(port: 4578, timeout: .milliseconds(30)) { _ in
                    XCTFail("No status request before this child's exact ready line")
                    throw URLError(.cannotConnectToHost)
                }
                XCTFail("Unexpected readiness")
            } catch let error as DemoEngine.Failure {
                XCTAssertEqual(error, conflict ? .portInUse : .timeout)
            }
            XCTAssertEqual(child.stops, 0)
            child.idle = true
            XCTAssertTrue(try engine.stop())
            XCTAssertEqual(child.stops, conflict ? 0 : 1)
        }
    }

    @MainActor
    func testStatusTimeoutDoesNotTerminateChild() async throws {
        let child = FakeChild()
        child.readyLine = "Поток · http://127.0.0.1:4578"
        let engine = DemoEngine { _ in child }
        do {
            try await engine.start(port: 4578, timeout: .milliseconds(50)) { _ in
                try await Task.sleep(for: .seconds(5))
                throw URLError(.timedOut)
            }
            XCTFail("Unexpected readiness")
        } catch let error as DemoEngine.Failure {
            XCTAssertEqual(error, .timeout)
        }
        XCTAssertFalse(try engine.stop())
        child.idle = true
        XCTAssertTrue(try engine.stop())
    }
}

#if DEBUG
extension DemoEngineTests {
    @MainActor
    func testResetOnlyRemovesOwnedIdleProfile() async throws {
        let files = FileManager.default
        let outside = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("keep".utf8).write(to: outside)
        defer { try? files.removeItem(at: outside) }
        let child = FakeChild()
        var directory: URL?
        let controller = DemoController(engine: DemoEngine { config in
            directory = config.profile
            child.readyLine = "Поток · \(config.origin)"
            return child
        })
        let stale = controller.session
        await controller.start()
        let profile = try XCTUnwrap(directory)
        try files.createSymbolicLink(at: profile.appendingPathComponent("link"), withDestinationURL: outside)
        controller.language = "ru"
        child.idle = false
        let busy = await controller.reset(session: controller.session)
        XCTAssertFalse(busy)
        XCTAssertTrue(files.fileExists(atPath: profile.path))
        XCTAssertEqual(controller.language, "ru")
        child.idle = true
        let outdated = await controller.reset(session: stale)
        XCTAssertFalse(outdated)
        XCTAssertEqual(child.stops, 0)
        let reset = await controller.reset(session: controller.session)
        XCTAssertTrue(reset)
        XCTAssertEqual(child.stops, 1)
        XCTAssertEqual(controller.language, "")
        XCTAssertFalse(files.fileExists(atPath: profile.path))
        XCTAssertEqual(try Data(contentsOf: outside), Data("keep".utf8))
    }

    @MainActor
    func testDemoControlsRespectOwnershipAndIdleConfirmation() async {
        let child = FakeChild()
        let controller = DemoController(engine: DemoEngine { config in
            child.readyLine = "Поток · \(config.origin)"
            return child
        })
        var states: [DemoController.State] = []
        let observation = controller.$state.sink { states.append($0) }
        defer { observation.cancel() }
        XCTAssertTrue(controller.canStart)
        XCTAssertFalse(controller.canStop)
        await controller.start()
        await controller.start()
        child.idle = false
        controller.stop()
        XCTAssertEqual(child.stops, 0)
        XCTAssertFalse(controller.canStart)
        XCTAssertTrue(controller.canStop)
        child.idle = true
        controller.stop()
        XCTAssertEqual(states, [.idle, .starting, .ready, .idle])
        XCTAssertEqual(child.stops, 1)
    }

    @MainActor
    func testDemoControlsTimeoutAndLaunchFailure() async {
        let child = FakeChild()
        let controller = DemoController(engine: DemoEngine { _ in child }, timeout: .milliseconds(10))
        await controller.start()
        XCTAssertEqual(controller.state, .timeout)
        XCTAssertFalse(controller.canStart)
        child.idle = true
        controller.stop()
        XCTAssertTrue(controller.canStart)

        let failed = DemoController(engine: DemoEngine { _ in throw DemoEngine.Failure.portInUse })
        await failed.start()
        XCTAssertEqual(failed.state, .portInUse)
        XCTAssertTrue(failed.canStart)
        XCTAssertFalse(failed.canStop)
    }
}
#endif
