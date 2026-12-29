#if DEBUG
import SwiftUI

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

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ru ? "Сверка YouTube без записи" : "Read-only YouTube verification").font(.headline)
            Text(ru ? "Нужны оба исходных аккаунта. Перенос не возобновится."
                    : "Both original accounts are required. Transfer will not resume.")
            Group {
                TextField(ru ? "UUID задания" : "Transfer UUID", text: $draftID)
                TextField(ru ? "ID плейлиста YouTube" : "YouTube playlist ID", text: $target)
            }
            .disabled(busy)
            .onChange(of: [draftID, target]) { _ in report = nil; failure = nil }
            if let report {
                switch report.saved.status {
                case .done: Text(ru ? "В журнале · завершено" : "Journal · complete")
                case .partial: Text(ru ? "В журнале · частично" : "Journal · partial")
                case .unverified: Text(ru ? "В журнале · не подтверждено" : "Journal · unverified")
                }
                if let added = report.saved.added {
                    Text((ru ? "Добавлено тогда · " : "Added at transfer · ") + String(added))
                }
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
