import Foundation

// Development-only contract. No production launcher or process lookup by port/PID.
struct DemoLaunch {
    let executable = URL(fileURLWithPath: "/opt/homebrew/bin/node")
    let arguments = ["server.mjs"]
    let profile: URL
    let port: UInt16

    var environment: [String: String] {
        ["PORT": String(port), "POTOK_DATA_DIR": profile.path]
    }

    var origin: String { "http://127.0.0.1:\(port)" }
}

@MainActor
protocol DemoChild: AnyObject {
    // Nonblocking observations of this child's stdout and exit only.
    var readyLine: String? { get }
    var exited: Bool { get }
    var portConflict: Bool { get }
    // Must refuse unknown/busy state and return true only after confirmed exit.
    func stopIfIdle() -> Bool
}

@MainActor
final class DemoEngine {
    enum Failure: Error, Equatable { case invalidPort, alreadyRunning, portInUse, exited, timeout }

    private var owned: (child: DemoChild, profile: URL)?
    var hasChild: Bool { owned != nil }
    var isRunning: Bool { owned?.child.exited == false }
    private let launch: (DemoLaunch) throws -> DemoChild

    init(launch: @escaping (DemoLaunch) throws -> DemoChild) {
        self.launch = launch
    }

    func start(port: UInt16, timeout: Duration = .seconds(5),
               transport: DemoAPI.Transport? = nil) async throws {
        guard port != 0 else { throw Failure.invalidPort }
        guard timeout > .zero else { throw Failure.timeout }
        guard owned == nil else { throw Failure.alreadyRunning }
        let files = FileManager.default
        let profile = files.temporaryDirectory.appendingPathComponent("potok-demo-\(UUID())")
        try files.createDirectory(at: profile, withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        let config = DemoLaunch(profile: profile, port: port)
        let child: DemoChild
        do {
            child = try launch(config)
        } catch {
            try files.removeItem(at: profile)
            throw error
        }
        owned = (child, profile)
        defer {
            if owned?.child === child && child.exited { try? clearProfile() }
        }

        let clock = ContinuousClock()
        let deadline = clock.now + timeout
        while true {
            try Task.checkCancellation()
            guard owned?.child === child else { throw Failure.exited }
            if child.portConflict { throw Failure.portInUse }
            if child.exited { throw Failure.exited }
            guard clock.now < deadline else { throw Failure.timeout }
            if child.readyLine == "Поток · \(config.origin)" { break }
            try await Task.sleep(for: .milliseconds(25))
        }

        // The transport must cooperate with cancellation.
        let api = try DemoAPI(port: Int(port), transport: transport)
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { _ = try await api.status() }
            group.addTask {
                try await Task.sleep(until: deadline, clock: clock)
                throw Failure.timeout
            }
            defer { group.cancelAll() }
            _ = try await group.next()
        }
        try Task.checkCancellation()
        guard owned?.child === child, !child.exited else { throw Failure.exited }
    }

    func stop() throws -> Bool {
        guard let child = owned?.child else { return true }
        guard child.exited || (child.stopIfIdle() && child.exited) else { return false }
        try clearProfile()
        return true
    }

    private func clearProfile() throws {
        if let profile = owned?.profile { try FileManager.default.removeItem(at: profile) }
        owned = nil
    }
}
