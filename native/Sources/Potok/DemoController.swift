#if DEBUG
import SwiftUI

@MainActor
final class DemoController: ObservableObject {
    enum State { case idle, starting, ready, error, timeout }
    @Published private(set) var state = State.idle
    private let engine: DemoEngine
    private let timeout: Duration
    private var stopRequested = false
    var canStart: Bool { state != .starting && !engine.hasChild }
    var canStop: Bool { state != .starting && engine.hasChild }

    init(engine: DemoEngine, timeout: Duration = .seconds(5)) {
        self.engine = engine
        self.timeout = timeout
    }

    func start() async {
        guard canStart else { return }
        stopRequested = false
        state = .starting
        do {
            try await engine.start(port: 4578, timeout: timeout) { _ in
                let json = #"{"version":"1","accounts":{"spotify":{"name":"Demo"},"youtube":{"name":"Demo"}}}"#
                return (Data(json.utf8), 200)
            }
            state = .ready
        } catch DemoEngine.Failure.timeout {
            state = .timeout
        } catch {
            state = .error
        }
        if stopRequested { stop() }
    }

    func stop() {
        if state == .starting { stopRequested = true; return }
        guard canStop else { return }
        do {
            if try engine.stop() { state = .idle }
        } catch {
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
        case .ready: return russian ? "Готов" : "Ready"
        case .error: return russian ? "Ошибка" : "Error"
        case .timeout: return russian ? "Время ожидания истекло" : "Timed out"
        }
    }

    var body: some View {
        Section(russian ? "Демо · имитация движка" : "Demo · simulated engine") {
            Text(status)
            HStack {
                Button(russian ? "Запустить" : "Start") { Task { await controller.start() } }
                    .disabled(!controller.canStart)
                Button(russian ? "Остановить" : "Stop") { controller.stop() }
                    .disabled(!controller.canStop)
            }
        }
        .onDisappear { controller.stop() }
    }
}
#endif
