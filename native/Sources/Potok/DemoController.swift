#if DEBUG
import SwiftUI

@MainActor
final class DemoController: ObservableObject {
    enum State { case idle, starting, ready, stopping, error, timeout, portInUse }
    @Published private(set) var state = State.idle
    @Published var language = ""
    @Published private(set) var session = UUID()
    var locale: Locale { language.isEmpty ? .autoupdatingCurrent : Locale(identifier: language) }
    var canReset: Bool { applying == nil && (canStart || canStop) }

    func reset(session expected: UUID) async -> Bool {
        guard session == expected, canReset else { return false }
        if engine.hasChild {
            stop()
            while state == .stopping {
                do { try await Task.sleep(for: .milliseconds(50)) } catch { return false }
            }
            guard state == .idle, !engine.hasChild, session == expected else { return false }
        }
        language = ""
        session = UUID()
        state = .idle
        return true
    }

    private let engine: DemoEngine
    private(set) var port: UInt16?
    private let timeout: Duration
    private var stopRequested = false
    var canStart: Bool { state != .starting && state != .stopping && !engine.hasChild }
    @Published private var applying: UUID?
    var canStop: Bool { applying == nil && state != .starting && state != .stopping && engine.hasChild }

    init(engine: DemoEngine, timeout: Duration = .seconds(5)) {
        self.engine = engine
        self.timeout = timeout
    }

    // Isolated demo only. Keep ownership across gaps between progress polls.
    static func checkout(port: UInt16 = .random(in: 49152...65535)) -> DemoController {
        let activity = Activity()
        let controller = DemoController(engine: DemoEngine { config in
            try DemoProcess(developerDemo: config) { activity.count == 0 }
        })
        controller.activity = activity
        controller.port = port
        return controller
    }

    private final class Activity { var count = 0 }
    private var activity = Activity()

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        guard state == .ready, engine.isRunning, let port,
              request.url?.port == Int(port), request.url?.host == "127.0.0.1" else {
            throw URLError(.cannotConnectToHost)
        }
        activity.count += 1
        defer { activity.count -= 1 }
        if ["apply", "verify"].contains(request.url?.lastPathComponent ?? "") {
            guard applying == nil, let id = request.url?.deletingLastPathComponent().lastPathComponent,
                  let uuid = UUID(uuidString: id) else { throw DemoAPI.Failure.invalidDecision }
            applying = uuid
            // A closed sheet or lost response must not strand the shutdown guard.
            Task { [weak self] in
                while self?.applying == uuid {
                    try await Task.sleep(for: .seconds(2))
                    guard let self, self.applying == uuid, self.state == .ready else { return }
                    let api = try DemoAPI(port: Int(port), transport: self.send)
                    _ = try? await api.snapshot(uuid)
                }
            }
        }
        let result = try await DemoAPI.send(request)
        if let applying, (200...202).contains(result.1),
           let snapshot = try? JSONDecoder().decode(DemoDraft.self, from: result.0),
           snapshot.id == applying, snapshot.status != "applying" {
            self.applying = nil
        }
        return result
    }

    func start() async {
        guard canStart else { return }
        session = UUID()
        stopRequested = false
        applying = nil
        state = .starting
        do {
            if let port {
                try await engine.start(port: port, timeout: timeout)
            } else {
                try await engine.start(port: 4578, timeout: timeout) { _ in
                    let json = #"{"version":"1","accounts":{"spotify":{"name":"Demo"},"youtube":{"name":"Demo"}}}"#
                    return (Data(json.utf8), 200)
                }
            }
            state = .ready
            if port != nil {
                Task { [weak self] in
                    while self?.state == .ready {
                        if self?.engine.isRunning == false {
                            self?.finishStop(result: .error)
                            return
                        }
                        try await Task.sleep(for: .milliseconds(500))
                    }
                }
            }
        } catch DemoEngine.Failure.portInUse {
            state = .portInUse
        } catch DemoEngine.Failure.timeout {
            state = .timeout
        } catch {
            state = .error
        }
        if stopRequested { stop() }
        else if port != nil && state != .ready && engine.hasChild {
            finishStop(result: state)
        }
    }

    func stop() {
        if state == .starting { stopRequested = true; return }
        guard canStop else { return }
        if port != nil {
            finishStop(result: .idle)
            return
        }
        do {
            if try engine.stop() { state = .idle }
        } catch {
            state = .error
        }
    }
    private func finishStop(result: State) {
        state = .stopping
        Task {
            for _ in 0..<150 {
                do {
                    if try engine.stop() { state = result; return }
                    try await Task.sleep(for: .milliseconds(50))
                } catch { break }
            }
            state = .error
        }
    }
}

@MainActor
final class SimulatedDemoChild: DemoChild {
    let readyLine: String?
    let portConflict = false
    private(set) var exited = false
    init(_ config: DemoLaunch) { readyLine = "Поток · \(config.origin)" }
    func stopIfIdle() -> Bool { exited = true; return true }
}

@MainActor
struct DemoControls: View {
    @ObservedObject var controller: DemoController
    let russian: Bool

    private var status: String {
        switch controller.state {
        case .idle: return russian ? "Остановлен" : "Idle"
        case .starting: return russian ? "Запуск…" : "Starting…"
        case .stopping: return russian ? "Остановка…" : "Stopping…"
        case .portInUse: return russian ? "Порт занят" : "Port in use"
        case .ready: return russian ? "Готов" : "Ready"
        case .error: return russian ? "Ошибка" : "Error"
        case .timeout: return russian ? "Время ожидания истекло" : "Timed out"
        }
    }

    var body: some View {
        let title = controller.port == nil
            ? (russian ? "Демо · имитация движка" : "Demo · simulated engine")
            : (russian ? "Локальное демо · временный профиль" : "Local demo · temporary profile")
        Section(title) {
            Text(status)
            HStack {
                Button(russian ? "Запустить" : "Start") { Task { await controller.start() } }
                    .disabled(!controller.canStart)
                Button(russian ? "Остановить" : "Stop") { controller.stop() }
                    .disabled(!controller.canStop)
            }
        }

    }
}
#endif
