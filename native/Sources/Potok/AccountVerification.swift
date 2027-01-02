#if DEBUG || POTOK_PREVIEW
import SwiftUI
import UniformTypeIdentifiers

struct CSVReportLabels {
    struct Label { let title, artist: String }
    let id: UUID
    let target: String
    let entries: [Label]

    init?(draft: AccountConnection.Preview, source: AccountConnection.LocalSource) {
        guard source.kind == "csv", source.dest == .youtube, !source.partial, draft.source == "csv", draft.sourceId == source.id,
              draft.dest == "youtube", draft.importPartial == false, let rows = draft.rows,
              rows.count == draft.total, rows.count == draft.processed,
              rows.enumerated().allSatisfy({ $0.element.position == $0.offset + 1 && $0.element.originalPosition == $0.offset + 1 }) else { return nil }
        id = draft.id; target = draft.targetId
        entries = rows.map { Label(title:$0.source.title, artist:$0.source.artist) }
    }

    func labels(for report: AccountConnection.Verification) -> [Int:Label]? {
        guard report.id == id, report.targetId == target, report.saved.rows.count == entries.count,
              report.saved.rows.enumerated().allSatisfy({ $0.element.position == $0.offset + 1 && $0.element.originalPosition == $0.offset + 1 }) else { return nil }
        return Dictionary(uniqueKeysWithValues:entries.enumerated().map { ($0.offset + 1, $0.element) })
    }
}

enum ReportRowFilter: String, CaseIterable, Identifiable {
    case all, attention, skipped, notSent
    var id: String { rawValue }

    func label(_ ru: Bool) -> String {
        switch self {
        case .all: return ru ? "Все" : "All"
        case .attention: return ru ? "Не подтверждено" : "Unverified"
        case .skipped: return ru ? "Пропущено" : "Skipped"
        case .notSent: return ru ? "Не отправлено" : "Not sent"
        }
    }

    func rows(_ rows: [AccountConnection.Verification.Saved.Row], query: String = "", labels: [Int:CSVReportLabels.Label] = [:]) -> [AccountConnection.Verification.Saved.Row] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return rows.filter { row in
            let position = String(row.originalPosition ?? row.position)
            let matches: Bool
            if term.isEmpty { matches = true }
            else if term.hasPrefix("#") { matches = String(term.dropFirst()) == position }
            else { matches = term == position || (row.candidateId?.localizedCaseInsensitiveContains(term) ?? false) ||
                (labels[row.position]?.title.localizedCaseInsensitiveContains(term) ?? false) ||
                (labels[row.position]?.artist.localizedCaseInsensitiveContains(term) ?? false) }
            guard matches else { return false }
            switch self {
            case .all: return true
            case .attention:
                return row.continuation == .intent || row.continuation == .uncertain ||
                    row.outcome == .unverified
            case .skipped: return row.outcome == .skipped
            case .notSent:
                return row.outcome == .notSent && (row.continuation == nil || row.continuation == .notSent)
            }
        }
    }
}

enum ReportRowText {
    static func outcome(_ value: AccountConnection.Verification.Saved.Row.Outcome, _ ru: Bool) -> String {
        switch value {
        case .added: return ru ? "Добавлено" : "Added"
        case .already: return ru ? "Уже было" : "Already present"
        case .skipped: return ru ? "Пропущено" : "Skipped"
        case .duplicate: return ru ? "Повтор" : "Duplicate"
        case .notSent: return ru ? "Не отправлено" : "Not sent"
        case .unverified: return ru ? "Не подтверждено" : "Unverified"
        }
    }
    static func attempt(_ value: AccountConnection.Verification.Saved.Row.Attempt, _ ru: Bool) -> String {
        switch value {
        case .accepted: return ru ? "Принято" : "Accepted"
        case .intent: return ru ? "Нет ответа" : "Pending"
        case .uncertain: return ru ? "Неизвестно" : "Unknown"
        case .notSent: return ru ? "Не отправлено" : "Not sent"
        }
    }
}

struct VerificationCSVFile: FileDocument {
    static var readableContentTypes: [UTType] { [.commaSeparatedText] }
    let data: Data

    init(rows: [AccountConnection.Verification.Saved.Row], ru: Bool) {
        func cell(_ input: String) -> String {
            func ignored(_ value: Character) -> Bool {
                value.isWhitespace || value.unicodeScalars.allSatisfy { CharacterSet.controlCharacters.contains($0) }
            }
            let leading = input.prefix(while: ignored)
            let first = input.drop(while: ignored).first
            let risky = leading.unicodeScalars.contains { CharacterSet.controlCharacters.contains($0) } ||
                first.map { "=+-@".contains($0) } == true
            let safe = (risky ? "'" : "") + input
            return "\"" + safe.replacingOccurrences(of: "\"", with: "\"\"") + "\""
        }
        var lines = ["position,candidate_id,status,continuation"]
        lines += rows.map { row in
            [String(row.originalPosition ?? row.position), row.candidateId ?? "—",
             ReportRowText.outcome(row.outcome, ru), row.continuation.map { ReportRowText.attempt($0, ru) } ?? ""]
                .map(cell).joined(separator: ",")
        }
        data = Data((lines.joined(separator: "\r\n") + "\r\n").utf8)
    }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents:data) }
}

private extension AccountConnection.Verification.Saved.Successor {
    func summary(_ ru: Bool) -> String {
        ru ? "Продолжение · Принято \(accepted) · Нет ответа \(intent) · Неизвестно \(uncertain) · Не отправлено \(notSent)"
           : "Continuation · Accepted \(accepted) · Pending \(intent) · Unknown \(uncertain) · Not sent \(notSent)"
    }
}

@MainActor
struct AccountVerification: View {
    static func reconnectHelp(_ failure: AccountConnection.Failure, ru: Bool) -> String? {
        switch failure {
        case .offline, .http(500), .http(502), .http(503), .http(504):
            return ru ? "Связь со сверкой потеряна. Закройте отчёт, в «Аккаунты» обновите состояние или запустите движок. Затем в истории откройте отчёт и повторите сверку. Перенос не запускается."
                      : "Verification connection lost. Close the report, refresh Accounts or start the engine, then reopen the report in History and verify again. This does not start a transfer."
        case .forbidden, .http(401):
            return ru ? "Нет доступа к прежнему аккаунту или цели. Закройте отчёт, проверьте подключение того же аккаунта в «Аккаунты», затем откройте отчёт в истории и повторите сверку. Перенос не запускается."
                      : "The original account or target is unavailable. Close the report, check the same account in Accounts, then reopen the report in History and verify again. This does not start a transfer."
        default: return nil
        }
    }
    let api: AccountConnection
    let ru: Bool
    @State var draftID = ""
    @State var target = ""
    var csvLabels: CSVReportLabels? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var report: AccountConnection.Verification?
    @State private var failure: AccountConnection.Failure?

    @State private var preparing = false
    @State private var exporting = false
    @State private var exportFailed = false
    @State private var exportingCSV = false
    @State private var csvRows: [AccountConnection.Verification.Saved.Row] = []
    @State private var csvScope = "all"
    @State private var rowFilter: ReportRowFilter = .all
    @State private var rowQuery = ""

    private func label(_ outcome: AccountConnection.Verification.Saved.Row.Outcome) -> String {
        ReportRowText.outcome(outcome, ru)
    }

    @ViewBuilder private func history(_ report: AccountConnection.Verification) -> some View {
        let saved = report.saved
        let failed = saved.failed.map { String($0) } ?? "—"
        let added = saved.added.map { String($0) } ?? "—"
        Text(ru ? "Добавлено \(added) · Уже было \(saved.already) · Пропущено \(saved.skipped) · Ошибки \(failed)"
                : "Added \(added) · Already present \(saved.already) · Skipped \(saved.skipped) · Failed \(failed)")
        Text(ru ? "Повторы \(saved.duplicate) · Не отправлено \(saved.notSent) · Не подтверждено \(saved.unverified)"
                : "Duplicates \(saved.duplicate) · Not sent \(saved.notSent) · Unverified \(saved.unverified)")
        if let child = saved.successor { Text(child.summary(ru)).font(.callout) }
        let labels = csvLabels?.labels(for:report)
        let shown = rowFilter.rows(saved.rows, query:rowQuery, labels:labels ?? [:])
        HStack {
            Picker(ru ? "Строки отчёта" : "Report rows", selection: $rowFilter) {
                ForEach(ReportRowFilter.allCases) { item in Text(item.label(ru)).tag(item) }
            }.pickerStyle(.menu)
            Text(ru ? "\(shown.count) из \(saved.rows.count)" : "\(shown.count) of \(saved.rows.count)")
                .foregroundStyle(.secondary)
        }
        HStack {
            TextField(labels == nil ? (ru ? "Позиция или ID" : "Position or ID") : (ru ? "Название, исполнитель, позиция или ID" : "Title, artist, position or ID"), text:$rowQuery)
                .accessibilityLabel(labels == nil ? (ru ? "Поиск по отчёту: позиция или ID" : "Search report by position or ID") : (ru ? "Поиск по отчёту" : "Search report"))
            if !rowQuery.isEmpty {
                Button(ru ? "Очистить поиск" : "Clear search") { rowQuery = "" }
            }
        }
        if labels == nil {
            Text(ru ? "Названия и исполнители этого отчёта недоступны; поиск по позиции и ID." : "Titles and artists are unavailable for this report; search by position or ID.").font(.caption).foregroundStyle(.secondary)
        }
        if shown.isEmpty { Text(ru ? "Нет подходящих строк." : "No matching rows.") }
        List(shown, id: \.position) { row in
            HStack {
                Text(String(row.originalPosition ?? row.position))
                if let label = labels?[row.position] { Text([label.artist, label.title].filter { !$0.isEmpty }.joined(separator:" — ")) }
                Text(row.candidateId ?? "—").textSelection(.enabled)
                Spacer()
                Text(label(row.outcome))
                if let attempt = row.continuation {
                    Text("→ " + ReportRowText.attempt(attempt, ru))
                }
            }
        }.frame(height: 155)
        if !report.missingUnsent.isEmpty, api.ownerPipe != nil {
            Button(ru ? "Подготовить продолжение…" : "Prepare continuation…") { preparing = true }
                .disabled(busy)
                .sheet(isPresented: $preparing, onDismiss: { self.report = nil }) {
                    ContinuationSheet(api: api, report: report, ru: ru)
                }
        }
        Button(ru ? "Экспорт отчёта JSON…" : "Export report JSON…") { exportFailed = false; exporting = true }
            .fileExporter(isPresented: $exporting, document: ReportFile(report),
                          contentType: .json, defaultFilename: "Potok-\(report.id)") { result in
                if case .failure = result { exportFailed = true }
            }
        Button("CSV · " + rowFilter.label(ru) + (rowQuery.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ? "" : (ru ? " · результаты поиска" : " · search results")) + "…") {
            csvRows = shown
            csvScope = rowFilter.rawValue + (rowQuery.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ? "" : "-search")
            exportFailed = false; exportingCSV = true
        }
        .fileExporter(isPresented: $exportingCSV, document: VerificationCSVFile(rows:csvRows, ru:ru),
                      contentType:.commaSeparatedText, defaultFilename:"Potok-\(report.id)-\(csvScope)") { result in
            if case .failure(let error) = result {
                let issue = error as NSError
                if issue.domain != NSCocoaErrorDomain || issue.code != NSUserCancelledError { exportFailed = true }
            }
        }
        if exportFailed { Text(ru ? "Не удалось сохранить отчёт." : "Could not save report.") }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ru ? "Сверка без записи" : "Read-only verification").font(.headline)
            Text(ru ? "Нужны те же аккаунты сервисов. Сверка не возобновляет перенос."
                    : "Use the same connected accounts. Verification does not resume writes.")
            Text(ru ? "Если Google сообщил об исчерпании квоты, проверьте её в Google Cloud. После восстановления сверку можно повторить; продолжение требует отдельного подтверждения и исключает уже отправленные и неопределённые ID."
                    : "If Google reported exhausted quota, check it in Google Cloud. Once available, verify again; continuation requires separate confirmation and excludes already sent and uncertain IDs.")
                .font(.caption)
            Group {
                TextField(ru ? "UUID задания" : "Transfer UUID", text: $draftID)
                TextField(ru ? "ID целевого плейлиста" : "Target playlist ID", text: $target)
            }
            .disabled(busy)
            .onChange(of: [draftID, target]) { _ in report = nil; failure = nil; rowFilter = .all; rowQuery = "" }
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
                Text(ru ? "Отсутствует \(report.missing.count), из них с попыткой записи \(report.unverified.count)"
                        : "Missing \(report.missing.count), including \(report.unverified.count) attempted IDs")
            }
            if let failure {
                if let help = Self.reconnectHelp(failure, ru:ru) {
                    Text(help)
                } else { switch failure {
                case .busy: Text(ru ? "409 · Проверьте задание и цель или дождитесь завершения."
                                   : "409 · Check transfer and target or wait for completion.")
                case .malformed:
                    Text(ru ? "Сверка не подтверждена. Проверьте ID и соединение."
                            : "Verification unavailable. Check IDs and connection.")
                default: Text(AccountPlaylists.message(failure, ru: ru))
                } }
            }
            HStack {
                if busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(failure == nil ? (ru ? "Сверить" : "Verify") : (ru ? "Повторить сверку" : "Verify again")) {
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

@MainActor
struct AccountHistory: View {
    @ObservedObject var panel: AccountPanel
    let api: AccountConnection
    let ru: Bool
    @State private var history: AccountProcess.History?
    @State private var selected: AccountProcess.History.Entry?
    @State private var failed = false
    @State private var showingSync = false

    private func label(_ status: AccountConnection.Verification.Saved.Status) -> String {
        switch status {
        case .done: return ru ? "Завершено" : "Complete"
        case .partial: return ru ? "Частично" : "Partial"
        case .unverified: return ru ? "Не подтверждено" : "Unverified"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(ru ? "История переносов" : "Transfer history").font(.headline)
            Text(ru ? "Последние 30 журналов · Только подключённые аккаунты. Сверка не возобновляет перенос."
                    : "Latest 30 journals · Connected accounts only. Verification never resumes a transfer.")
            if let history {
                if history.incomplete {
                    Text(ru ? "Некоторые журналы не удалось прочитать." : "Some journals could not be read.")
                }
                if let sync = history.sync {
                    GroupBox(ru ? "Синхронизация CSV → YouTube" : "CSV → YouTube sync") {
                        VStack(alignment: .leading) {
                            Text(sync.targetId).textSelection(.enabled)
                            Button(ru ? "Открыть отчёт…" : "Open report…") { showingSync = true }
                                .disabled(history.incomplete || sync.run == nil)
                            ForEach(sync.rows, id: \.position) { row in
                                Text("#\(row.position) · " + row.status.label(ru))
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                if history.entries.isEmpty && history.sync == nil {
                    Text(ru ? "Нет доступных переносов." : "No available transfers.")
                } else {
                    List(history.entries) { entry in
                        VStack(alignment: .leading) {
                            HStack {
                                Text(Date(timeIntervalSince1970: entry.at / 1000), format: .dateTime.day().month().year().hour().minute())
                                Text(label(entry.status)).bold()
                                Spacer()
                                Button(ru ? "Сверка и отчёт…" : "Verify and report…") { selected = entry }
                            }
                            Text("\(entry.source) → \(entry.dest) · \(entry.targetId)").textSelection(.enabled)
                            let added = entry.added.map { String($0) } ?? "—"
                            if let child = entry.successor { Text(child.summary(ru)).font(.caption) }
                            Text(ru ? "Добавлено \(added) · Было \(entry.already) · Пропуск \(entry.skipped) · Не подтверждено \(entry.unverified) · Не отправлено \(entry.notSent)"
                                    : "Added \(added) · Existing \(entry.already) · Skipped \(entry.skipped) · Unverified \(entry.unverified) · Not sent \(entry.notSent)")
                                .font(.caption)
                        }.padding(.vertical, 4)
                    }.frame(minHeight: 180)
                }
            } else if failed {
                Text(ru ? "История недоступна. Дождитесь завершения операции и повторите." : "History unavailable. Wait for the operation to finish and retry.")
            } else { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: panel.statusGeneration) {
            history = nil
            selected = nil
            showingSync = false
            failed = false
            do {
                let result = try await panel.history()
                if !Task.isCancelled { history = result }
            } catch { if !Task.isCancelled { failed = true } }
        }
        .sheet(isPresented: $showingSync) {
            if let sync = history?.sync { SyncSavedReport(panel:panel, api:api, expected:sync, ru:ru) }
        }
        .sheet(item: $selected) { entry in
            AccountVerification(api: api, ru: ru, draftID: entry.id.uuidString, target: entry.targetId)
        }
    }
}

@MainActor
private struct SyncSavedReport: View {
    @ObservedObject var panel: AccountPanel
    let api: AccountConnection
    let expected: AccountConnection.CSVSync.Receipt
    let ru: Bool
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model = AccountConnection.SyncHistoryReport()
    @StateObject private var recovery = AccountConnection.SyncReservationRecovery()
    @State private var confirmCancellation = false
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(ru ? "Отчёт синхронизации" : "Sync report").font(.headline)
            if let receipt = model.receipt {
                Text((ru ? "Цель: " : "Target: ") + receipt.targetId).textSelection(.enabled)
                Text(ru ? "Ревизия: \(receipt.revision)" : "Revision: \(receipt.revision)")
                ScrollView {
                    VStack(alignment:.leading) {
                        ForEach(receipt.rows, id: \.position) { row in
                            Text("#\(row.position) · \(row.id ?? "") · " + row.status.label(ru))
                                .textSelection(.enabled)
                        }
                    }
                }.frame(maxHeight:300)
                Text(ru ? "Перенос не возобновляется автоматически." : "The transfer does not resume automatically.")
                if receipt.subset == true {
                    switch recovery.state {
                    case .unstarted:
                        Text(ru ? "Резерв не запущен." : "Reservation not started.")
                        Button(ru ? "Отменить резерв…" : "Cancel reservation…") { confirmCancellation = true }
                            .disabled(recovery.busy)
                    case .started: Text(ru ? "Задание начато. Отмена резерва недоступна." : "Job started. Reservation cannot be cancelled.")
                    case .cancelled: Text(ru ? "Резерв отменён. Для новой партии нужно новое подтверждение." : "Reservation cancelled. A new selection requires fresh consent.")
                    case .unknown:
                        Text(ru ? "Состояние резерва не подтверждено." : "Reservation state is unconfirmed.")
                        Button(ru ? "Проверить резерв" : "Check reservation") { Task { await recovery.lookup(api, receipt:receipt) } }
                            .disabled(recovery.busy)
                    }
                    if recovery.busy { ProgressView() }
                    if recovery.failed { Text(ru ? "Не удалось проверить состояние. Повторите проверку." : "Could not verify state. Check again.") }
                }
            } else if model.failed {
                Text(ru ? "Отчёт недоступен или контекст изменился." : "Report unavailable or context changed.")
            } else { ProgressView() }
            Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
        }.padding().frame(width:460)
        .confirmationDialog(ru ? "Отменить незапущенный резерв?" : "Cancel the unstarted reservation?",
                            isPresented:$confirmCancellation) {
            Button(ru ? "Отменить резерв" : "Cancel reservation", role:.destructive) {
                if let receipt = model.receipt { Task { await recovery.cancel(api, receipt:receipt) } }
            }
            Button(ru ? "Назад" : "Back", role:.cancel) {}
        } message: {
            Text(ru ? "Для новой партии потребуется новое подтверждение." : "A new selection requires fresh consent.")
        }
        .task {
            await model.load(expected:expected) { try await panel.history() }
            if let receipt = model.receipt, receipt.subset == true { await recovery.lookup(api, receipt:receipt) }
        }
        .onChange(of:panel.statusGeneration) { _ in model.clear(); recovery.clear(); dismiss() }
        .onDisappear { model.clear(); recovery.clear() }
    }
}
#endif
