import SwiftUI

struct DemoHistory: View {
    let port: Int
    let transport: DemoAPI.Transport?
    let russian: Bool
    let temporary: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var items: [DemoAPI.Recent] = []
    @State private var selected: DemoAPI.Recent?
    @State private var report: DemoDraft?
    @State private var loading = true
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                if selected != nil {
                    Button(russian ? "Назад" : "Back") { selected = nil }
                }
                Text(selected?.name ?? (russian ? "История переносов" : "Transfer history")).font(.headline)
                Spacer()
                Button(russian ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            Text(temporary
                 ? (russian ? "Временная история исчезнет при остановке движка."
                            : "Temporary history is removed when the engine stops.")
                 : (russian ? "Демо-история текущего сервера. Хранение зависит от профиля."
                            : "Demo history on this server. Retention depends on its profile."))
                .foregroundStyle(.secondary)
            if loading {
                ProgressView()
            } else if failed {
                Text(russian ? "История или отчёт недоступны" : "History or report unavailable")
                Button(russian ? "Повторить" : "Retry") { Task { await load() } }
            } else if let report {
                Text(status(report.status))
                DemoReportView(draft: report, russian: russian)
            } else if items.isEmpty {
                Text(russian ? "Пока нет переносов" : "No transfers yet")
            } else {
                List(items) { item in
                    Button { selected = item } label: {
                        HStack {
                            Text(item.name)
                            Spacer()
                            Text(Date(timeIntervalSince1970: item.createdAt / 1000), format: .dateTime)
                            Text(status(item.status))
                            Image(systemName: "chevron.right").accessibilityHidden(true)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
            Spacer(minLength: 0)
        }
        .padding()
        .frame(width: 560, height: 410)
        .task(id: selected?.id) { await load() }
    }

    private func status(_ code: String) -> String {
        code == "done" ? (russian ? "Завершён" : "Complete") : (russian ? "Частично" : "Partial")
    }

    @MainActor private func load() async {
        let id = selected?.id
        loading = true
        failed = false
        report = nil
        defer { if selected?.id == id { loading = false } }
        do {
            let api = try DemoAPI(port: port, transport: transport)
            if let id {
                let snapshot = try await api.snapshot(id)
                guard selected?.id == id, !Task.isCancelled else { return }
                guard ["done", "partial"].contains(snapshot.status) else { throw DemoAPI.Failure.invalidResponse }
                report = snapshot
            } else {
                items = try await api.history()
            }
        } catch {
            if !Task.isCancelled && selected?.id == id { failed = true }
        }
    }
}
