import Foundation

@MainActor
final class DemoProcess: DemoChild {
    private let process = Process()
    private let idleConfirmed: () -> Bool
    private var stopping = false
    private(set) var readyLine: String?
    private(set) var portConflict = false
    var exited: Bool { !process.isRunning }

    convenience init(config: DemoLaunch, fixtureInput: Pipe, idleConfirmed: @escaping () -> Bool) throws {
        try self.init(config: config, executable: URL(fileURLWithPath: "/bin/cat"),
                      arguments: ["-u"], input: fixtureInput, idleConfirmed: idleConfirmed)
    }

    #if DEBUG
    convenience init(developerDemo config: DemoLaunch, idleConfirmed: @escaping () -> Bool) throws {
        let bundle = Bundle.main.bundleURL
        if bundle.pathExtension == "app" {
            let node = bundle.appendingPathComponent("Contents/Helpers/node")
            let script = bundle.appendingPathComponent("Contents/Resources/engine/server.mjs")
            try self.init(config: config, executable: node, arguments: [script.path, "--native-demo"],
                          input: FileHandle.nullDevice, idleConfirmed: idleConfirmed)
            return
        }
        let source = URL(fileURLWithPath: #filePath)
        let checkout = source.deletingLastPathComponent().appendingPathComponent("../../..").standardizedFileURL
        let script = checkout.appendingPathComponent("server.mjs")
        try self.init(config: config, executable: config.executable, arguments: [script.path],
                      input: FileHandle.nullDevice, idleConfirmed: idleConfirmed)
    }
    #endif

    private init(config: DemoLaunch, executable: URL, arguments: [String], input: Any,
                 idleConfirmed: @escaping () -> Bool) throws {
        self.idleConfirmed = idleConfirmed
        let output = Pipe()
        let errors = Pipe()
        process.executableURL = executable
        process.arguments = arguments
        process.currentDirectoryURL = config.profile
        process.environment = config.environment
        process.standardInput = input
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
