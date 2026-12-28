import Foundation

@MainActor
final class DemoProcess: DemoChild {
    private let process = Process()
    private let idleConfirmed: () -> Bool
    private var stopping = false
    private(set) var readyLine: String?
    private(set) var portConflict = false
    var exited: Bool { !process.isRunning }

    // Only the system echo fixture is trusted here. No path or argv from UI.
    init(config: DemoLaunch, fixtureInput: Pipe, idleConfirmed: @escaping () -> Bool) throws {
        self.idleConfirmed = idleConfirmed
        let output = Pipe()
        let errors = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/cat")
        process.arguments = ["-u"]
        process.currentDirectoryURL = config.profile
        process.environment = config.environment
        process.standardInput = fixtureInput
        process.standardOutput = output
        process.standardError = errors
        try process.run()

        Task { [weak self] in
            for try await line in output.fileHandleForReading.bytes.lines {
                if line == "Поток · \(config.origin)" { self?.readyLine = line }
            }
        }
        Task { [weak self] in
            for try await line in errors.fileHandleForReading.bytes.lines {
                if line.contains("EADDRINUSE") { self?.portConflict = true }
            }
        }
    }

    func stopIfIdle() -> Bool {
        guard !exited, !stopping, idleConfirmed() else { return exited }
        stopping = true
        process.terminate()
        return exited
    }
}
