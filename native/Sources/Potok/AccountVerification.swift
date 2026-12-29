#if DEBUG || POTOK_PREVIEW
import SwiftUI
import UniformTypeIdentifiers

@MainActor
struct AccountVerification: View {
    let api: AccountConnection
    let ru: Bool
    @State var draftID = ""
    @State var target = ""
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var report: AccountConnection.Verification?
    @State private var failure: AccountConnection.Failure?

    @State private var exporting = false
    @State private var exportFailed = false

    private func label(_ outcome: AccountConnection.Verification.Saved.Row.Outcome) -> String {
        switch outcome {
        case .added: return ru ? "Добавлено" : "Added"
        case .already: return ru ? "Уже было" : "Already present"
        case .skipped: return ru ? "Пропущено" : "Skipped"
        case .duplicate: return ru ? "Повтор" : "Duplicate"
        case .notSent: return ru ? "Не отправлено" : "Not sent"
        case .unverified: return ru ? "Не подтверждено" : "Unverified"
        }
    }

    @ViewBuilder private func history(_ report: AccountConnection.Verification) -> some View {
        let saved = report.saved
        let failed = saved.failed.map { String($0) } ?? "—"
        let added = saved.added.map { String($0) } ?? "—"
        Text(ru ? "Добавлено \(added) · Уже было \(saved.already) · Пропущено \(saved.skipped) · Ошибки \(failed)"
                : "Added \(added) · Already present \(saved.already) · Skipped \(saved.skipped) · Failed \(failed)")
        Text(ru ? "Повторы \(saved.duplicate) · Не отправлено \(saved.notSent) · Не подтверждено \(saved.unverified)"
                : "Duplicates \(saved.duplicate) · Not sent \(saved.notSent) · Unverified \(saved.unverified)")
        List(saved.rows, id: \.position) { row in
            HStack {
                Text(String(row.originalPosition ?? row.position))
                Text(row.candidateId ?? "—").textSelection(.enabled)
                Spacer()
                Text(label(row.outcome))
            }
        }.frame(height: 155)
        Button(ru ? "Экспорт JSON…" : "Export JSON…") { exportFailed = false; exporting = true }
            .fileExporter(isPresented: $exporting, document: ReportFile(report),
                          contentType: .json, defaultFilename: "Potok-\(report.id)") { result in
                if case .failure = result { exportFailed = true }
            }
        if exportFailed { Text(ru ? "Не удалось сохранить отчёт." : "Could not save report.") }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ru ? "Сверка без записи" : "Read-only verification").font(.headline)
            Text(ru ? "Нужны оба исходных аккаунта. Перенос не возобновится."
                    : "Both original accounts are required. Transfer will not resume.")
            Group {
                TextField(ru ? "UUID задания" : "Transfer UUID", text: $draftID)
                TextField(ru ? "ID целевого плейлиста" : "Target playlist ID", text: $target)
            }
            .disabled(busy)
            .onChange(of: [draftID, target]) { _ in report = nil; failure = nil }
            if let report {
                switch report.saved.status {
                case .done: Text(ru ? "В журнале · завершено" : "Journal · complete")
                case .partial: Text(ru ? "В журнале · частично" : "Journal · partial")
                case .unverified: Text(ru ? "В журнале · не подтверждено" : "Journal · unverified")
                }
                history(report)
                let present = report.selected - report.missing.count
                Text(ru ? "Сейчас в цели · \(present) из \(report.selected) уникальных треков"
                        : "Now in target · \(present) of \(report.selected) unique tracks")
                Text(ru ? "Отсутствует \(report.missing.count), из них отправлено без подтверждения \(report.unverified.count)"
                        : "Missing \(report.missing.count), including \(report.unverified.count) unconfirmed attempts")
            }
            if let failure {
                switch failure {
                case .busy: Text(ru ? "409 · Проверьте задание и цель или дождитесь завершения."
                                   : "409 · Check transfer and target or wait for completion.")
                case .offline, .malformed, .http(500):
                    Text(ru ? "Сверка не подтверждена. Проверьте ID и соединение."
                            : "Verification unavailable. Check IDs and connection.")
                default: Text(AccountPlaylists.message(failure, ru: ru))
                }
            }
            HStack {
                if busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(ru ? "Сверить" : "Verify") {
                    guard !busy, let id = UUID(uuidString: draftID) else { return }
                    busy = true
                    report = nil
                    failure = nil
                    Task {
                        defer { busy = false }
                        do { report = try await api.verify(id: id, target: target) }
                        catch { failure = error as? AccountConnection.Failure ?? .offline }
                    }
                }.disabled(UUID(uuidString: draftID) == nil || target.isEmpty)
            }.disabled(busy)
        }
        .padding().frame(width: 470).interactiveDismissDisabled(busy)
    }
}
#endif
