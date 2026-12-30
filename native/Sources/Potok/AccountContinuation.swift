#if DEBUG || POTOK_PREVIEW
import SwiftUI

@MainActor
final class AccountContinuation: ObservableObject {
    typealias Failure = AccountConnection.Failure
    typealias Action = AccountConnection.ContinuationAction
    enum Stage: String, Decodable { case idle, prepared, running, stopping, stopped, failed, verify, unknown, expired }
    private struct Ticket: Decodable {
        let id, confirmation: UUID
        let targetId: String
        let revision: Int
        let ids: [String]
    }
    private struct Reply: Decodable {
        let id: UUID?
        let state: Stage?
        let code, retryAfter: Int?
    }

    @Published private(set) var stage = Stage.idle
    @Published private(set) var busy = false
    @Published private(set) var failure: Failure?
    @Published private(set) var seconds = 0
    private var ticket: Ticket?
    private var deadline = ContinuousClock.now
    var active: Bool { stage == .running || stage == .stopping }

    func tick(_ now: ContinuousClock.Instant = .now) {
        guard stage == .prepared else { return }
        if now >= deadline { stage = .expired; ticket = nil; seconds = 0 }
        else { seconds = min(120, Int((deadline - now).components.seconds) + 1) }
    }

    func send(_ action: Action, api: AccountConnection, report: AccountConnection.Verification) async {
        guard !busy, let pipe = api.ownerPipe else { return }
        tick()
        var body: [String: Any] = ["id": report.id.uuidString.lowercased(), "targetId": report.targetId]
        if action == .prepare {
            guard stage == .idle, !report.missingUnsent.isEmpty else { return }
        } else {
            guard let ticket, ticket.id == report.id, ticket.targetId == report.targetId else { return }
            body["confirmation"] = ticket.confirmation.uuidString.lowercased()
            body["revision"] = ticket.revision
            switch action {
            case .confirm:
                guard stage == .prepared else { return }
                body["confirmed"] = true
                stage = .unknown // Consume before awaiting even if the reply is lost.
            case .stop:
                guard stage == .running else { return }
                stage = .stopping
            case .status:
                guard active || stage == .unknown else { return }
            case .prepare: return
            }
        }
        busy = true
        failure = nil
        defer { busy = false }
        do {
            if action == .prepare {
                _ = try await api.prepareContinuation(report)
                deadline = .now + .seconds(120)
            }
            let (data, status) = try await pipe(action, JSONSerialization.data(withJSONObject: body))
            let reply = try JSONDecoder().decode(Reply.self, from: data)
            guard status == (action == .confirm || action == .stop ? 202 : 200) else {
                throw reason(status, reply.retryAfter)
            }
            guard reply.id == report.id else { throw Failure.malformed }
            if action == .prepare {
                let value = try JSONDecoder().decode(Ticket.self, from: data)
                guard value.targetId == report.targetId, value.revision >= 0,
                      value.ids == report.missingUnsent.compactMap(\.candidateId) else { throw Failure.busy }
                ticket = value
                stage = .prepared
                tick()
            } else {
                guard let state = reply.state, [.running, .stopping, .stopped, .failed, .verify].contains(state)
                else { throw Failure.malformed }
                stage = state
                if state == .failed { failure = reason(reply.code ?? 500, reply.retryAfter) }
            }
        } catch {
            failure = error as? Failure ?? .offline
            stage = action == .prepare ? .failed : .unknown
        }
    }

    private func reason(_ code: Int, _ delay: Int?) -> Failure {
        if code == 409 { return .busy }
        if code == 403 { return .forbidden }
        if code == 429, let delay { return .retryAfter(delay) }
        return .http(code)
    }
}

@MainActor
struct ContinuationSheet: View {
    let api: AccountConnection
    let report: AccountConnection.Verification
    let ru: Bool
    @StateObject private var model = AccountContinuation()
    @Environment(\.dismiss) private var dismiss
    @FocusState private var cancelFocused: Bool

    private var message: String {
        switch model.stage {
        case .idle: return ru ? "Проверяем цель…" : "Checking target…"
        case .prepared: return ru ? "Подтверждение действует ещё \(model.seconds) с." : "Confirm within \(model.seconds) s."
        case .running: return ru ? "Идёт дозапись…" : "Continuing transfer…"
        case .stopping: return ru ? "Останавливаем после текущего пакета…" : "Stopping after the current batch…"
        case .stopped: return ru ? "Остановлено. Сверьте результат." : "Stopped. Verify the result."
        case .verify: return ru ? "Запросы завершены. Сверьте цель." : "Requests finished. Verify the target."
        case .expired: return ru ? "Время истекло. Сверьте цель заново." : "Confirmation expired. Verify again."
        case .failed: return ru ? "Операция прервана. Сверьте цель." : "Operation interrupted. Verify the target."
        case .unknown: return ru ? "Ответ не подтверждён. Проверьте статус или сверку. Не повторяйте запись."
                                 : "No confirmed reply. Check status or verify. Do not resubmit."
        }
    }

    var body: some View {
        let rows = report.missingUnsent
        VStack(alignment: .leading, spacing: 12) {
            Text(ru ? "Продолжение переноса" : "Continue transfer").font(.headline)
            Text(ru ? "Цель \(report.targetId) · \(rows.count) поз." : "Target \(report.targetId) · \(rows.count) tracks")
                .textSelection(.enabled)
            Text(ru ? "Только отсутствующие треки без предыдущих попыток записи."
                    : "Only missing tracks with no prior write attempt.")
            List(rows, id: \.position) { row in
                Text("\(row.originalPosition ?? row.position) · \(row.candidateId ?? "—")")
            }.frame(height: 150)
            HStack {
                if model.active || model.busy { ProgressView().controlSize(.small).accessibilityHidden(true) }
                Text(model.busy && model.stage == .unknown ? (ru ? "Ожидание ответа…" : "Waiting for reply…") : message)
            }
            if let error = model.failure {
                switch error {
                case .busy: Text(ru ? "409 · План изменился или истёк." : "409 · Plan changed or expired.")
                case .forbidden, .http(401), .http(429), .retryAfter:
                    Text(AccountPlaylists.message(error, ru: ru))
                default: Text(ru ? "Проверьте соединение с движком." : "Check the engine connection.")
                }
            }
            HStack {
                Button(model.stage == .prepared ? (ru ? "Отмена" : "Cancel") : (ru ? "Закрыть" : "Close")) { dismiss() }
                    .focused($cancelFocused).keyboardShortcut(.cancelAction).disabled(model.active)
                Spacer()
                if model.stage == .prepared {
                    Button(ru ? "Подтвердить дозапись" : "Confirm additions") { send(.confirm) }
                } else if model.stage == .running {
                    Button(ru ? "Остановить" : "Stop") { send(.stop) }
                } else if model.stage == .unknown {
                    Button(ru ? "Проверить статус" : "Check status") { send(.status) }
                }
            }.disabled(model.busy)
        }
        .padding().frame(width: 480)
        .interactiveDismissDisabled(model.busy || model.active)
        .task {
            await model.send(.prepare, api: api, report: report)
            cancelFocused = true
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(1)) } catch { break }
                model.tick()
                if model.active { await model.send(.status, api: api, report: report) }
            }
        }
    }

    private func send(_ action: AccountContinuation.Action) {
        Task { await model.send(action, api: api, report: report) }
    }
}
#endif
