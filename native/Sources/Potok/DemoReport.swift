import SwiftUI
import UniformTypeIdentifiers

struct DemoReport: Encodable {
    struct Entry: Codable {
        let position: Int
        let title: String?
        let artist: String?
        let result: String
    }
    let id: UUID
    let status: String
    let added: Int?
    let tracks: [Entry]
    var counts: [String: Int] { tracks.reduce(into: [:]) { $0[$1.result, default: 0] += 1 } }

    init?(_ draft: DemoDraft) {
        guard let rows = draft.rows, let outcomes = draft.outcomes,
              outcomes.count == (draft.total ?? rows.count), outcomes.count >= rows.count else { return nil }
        id = draft.id
        status = draft.status
        added = draft.added
        var failures = Set<String>()
        for event in draft.events ?? [] {
            failures.subtract(event.requestedIds ?? [])
            if let id = event.id, event.error != nil { failures.insert(id) }
        }
        let choices = draft.decisions
        tracks = outcomes.indices.map { index in
            let row = rows.indices.contains(index) ? rows[index] : nil
            let target = choices[String(index)] ?? row?.match?.id
            let code = outcomes[index]
            let failed = code == "unverified" && target.map(failures.contains) == true
            return Entry(position: index + 1, title: row?.source.title, artist: row?.source.artist,
                         result: failed ? "writeError" : code)
        }
    }
}

struct ReportFile<Report: Encodable>: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    let report: Report
    init(_ report: Report) { self.report = report }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: try JSONEncoder().encode(report))
    }
}

struct DemoReportView: View {
    let draft: DemoDraft
    let russian: Bool
    @State private var exporting = false
    @State private var failed = false

    private func label(_ code: String) -> String {
        switch code {
        case "added": return russian ? "Добавлено" : "Added"
        case "existing": return russian ? "Уже есть" : "Existing"
        case "skipped": return russian ? "Пропущено" : "Skipped"
        case "missing": return russian ? "Не найдено" : "Not found"
        case "duplicate": return russian ? "Повтор" : "Duplicate"
        case "searchFailed": return russian ? "Ошибка поиска" : "Search error"
        case "writeError": return russian ? "Ошибка записи" : "Write error"
        case "unverified": return russian ? "Не подтверждено" : "Unverified"
        case "unavailable": return russian ? "Недоступно" : "Unavailable"
        case "review": return russian ? "Без решения" : "Undecided"
        case "pending": return russian ? "В ожидании" : "Pending"
        default: return code
        }
    }

    var body: some View {
        if let report = DemoReport(draft) {
            let counts = report.counts
            HStack {
                Text(counts.keys.sorted().map { "\(label($0)): \(counts[$0] ?? 0)" }.joined(separator: " · "))
                    .font(.callout).fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button(russian ? "Экспорт JSON…" : "Export JSON…") { exporting = true }
                    .fileExporter(isPresented: $exporting, document: ReportFile(report),
                                  contentType: .json, defaultFilename: "Potok-\(draft.id)") { result in
                        if case .failure = result { failed = true } else { failed = false }
                    }
            }
            if failed { Text(russian ? "Ошибка экспорта" : "Export failed") }
            List(report.tracks, id: \.position) { item in
                HStack {
                    Text("\(item.position). " + [item.artist, item.title].compactMap { $0 }.joined(separator: " — "))
                    Spacer()
                    Text(label(item.result)).foregroundStyle(.secondary)
                }.accessibilityElement(children: .combine)
            }.listStyle(.inset)
        } else {
            Text(russian ? "Подробные итоги недоступны" : "Detailed results unavailable")
        }
    }
}
