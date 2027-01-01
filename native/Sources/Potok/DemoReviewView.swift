import SwiftUI

@MainActor
struct DemoReviewView: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var model: DemoReviewModel
    let selection: DemoSelection
    let russian: Bool

    @State private var pending: DemoAPI.DraftAction?
    @State private var confirming = false
    private var locked: Bool {
        model.stopping || model.phase == .saving || model.phase == .searching || model.phase == .applying
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(russian ? "Проверка совпадений" : "Review matches").font(.headline)
                Spacer()
                Button(russian ? "Обновить" : "Refresh") { Task { await model.load(selection) } }
                    .keyboardShortcut("r")
                    .disabled(model.phase == .loading || locked)
            }
            if model.submitted {
                transferStatus
            } else {
                reviewStatus
            }
            if model.stopFailed {
                Text(russian ? "Остановка не подтверждена. Проверьте состояние." : "Stop not confirmed. Check status.")
            } else if model.stopping || ((model.stopSent || model.draft?.stopRequested == true) && (locked || model.phase == .loading)) {
                Text(russian ? "Остановка запрошена…" : "Stop requested…")
            }
            let rows = model.draft?.rows ?? []

            if let index = model.searchIndex, rows.indices.contains(index) {
                searchPanel(index, row: rows[index])
            }
            if model.submitted, model.phase == .ready, let draft = model.draft {
                DemoReportView(draft: draft, russian: russian)
            } else {
                List(rows.indices, id: \.self) { index in
                    reviewRow(rows[index], index: index)
                }
                .listStyle(.inset)
            }
            HStack {
                Text(russian ? "Только демо" : "Demo only")
                    .foregroundStyle(.secondary)
                Spacer()
                if let action = model.action {
                    Button(actionLabel(action)) { pending = action }
                        .alert(item: $pending) { item in
                            Alert(title: Text(actionLabel(item) + "?"),
                                  message: Text(russian ? "Только текущий демо-черновик." : "Current demo draft only."),
                                  primaryButton: .default(Text(actionLabel(item))) {
                                      Task { await model.perform(item) }
                                  }, secondaryButton: .cancel())
                        }
                } else if !model.submitted {
                    Button(russian ? "Перенести…" : "Transfer…") { confirming = true }
                        .disabled(!model.canApply)
                }
                Button(russian ? "Закрыть" : "Close") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(locked)
            }
        }
        .padding()
        .frame(width: 560, height: 410)
        .interactiveDismissDisabled(locked)
        .alert(russian ? "Изменить демо-плейлист?" : "Update the demo playlist?", isPresented: $confirming) {
            Button(russian ? "Отмена" : "Cancel", role: .cancel) {}
            Button(russian ? "Перенести" : "Transfer") { Task { await model.apply() } }
        } message: {
            let count = model.draft?.selectedCount ?? 0
            Text(russian ? "Выбрано позиций: \(count). Повторы не добавятся."
                         : "Selected positions: \(count). Duplicates will be skipped.")
        }
        .task { await model.load(selection) }
    }

    private func actionLabel(_ action: DemoAPI.DraftAction) -> String {
        switch action {
        case .stop: return russian ? "Остановить" : "Stop"
        case .resume: return russian ? "Продолжить проверку" : "Resume matching"
        case .verify: return russian ? "Сверить без записи" : "Verify only"
        case .retry: return russian ? "Дозаписать недостающие" : "Add missing tracks"
        }
    }

    @ViewBuilder
    private var reviewStatus: some View {
        switch model.phase {
        case .applying: EmptyView()
        case .loading:
            ProgressView(russian ? "Сопоставление…" : "Matching…")
        case .searching:
            ProgressView(russian ? "Поиск…" : "Searching…")
        case .saving:
            ProgressView(russian ? "Сохранение…" : "Saving…")
        case .failed:
            Text(russian ? "Не удалось загрузить или сохранить решения. Нажмите «Обновить»."
                         : "Could not load or save decisions. Refresh to retry.")
        case .conflict:
            Text(russian ? "Черновик изменился. Данные обновлены. Повторите выбор."
                         : "Draft changed. Latest decisions loaded. Choose again.")
        case .ready:
            if model.draft?.status == "paused" {
                Text(russian ? "Проверка приостановлена" : "Matching paused")
            } else if model.draft?.error != nil {
                Text(russian ? "Проверка завершилась с ошибкой." : "Review encountered an error.")
            } else if model.draft?.rows?.isEmpty == true {
                Text(russian ? "Нет треков" : "No tracks")
            }
        }
    }

    @ViewBuilder
    private var transferStatus: some View {
        if model.phase == .failed || model.phase == .conflict {
            Text(russian ? "Перенос не подтверждён. Обновите состояние."
                         : "Transfer not confirmed. Refresh the status.")
        } else if model.phase == .ready && model.draft?.status == "partial" {
            let count = model.draft?.unverified.count ?? 0
            Text(russian ? "Перенос прерван · Не подтверждено: \(count)"
                         : "Transfer interrupted · Unverified: \(count)")
        } else if model.phase == .ready {
            Text(model.draft?.status == "done" && model.draft?.error == nil
                 ? (russian ? "Перенос завершён" : "Transfer complete")
                 : (russian ? "Перенос не завершён" : "Transfer incomplete"))
        } else if let progress = model.draft?.progress, model.draft?.status == "applying",
                  let total = progress.total, let done = progress.done, total > 0, (0...total).contains(done) {
            let writing = progress.phase == "writing"
            let label = writing ? (russian ? "Запись" : "Writing") : (russian ? "Проверка" : "Checking")
            ProgressView("\(label) · \(done) / \(total)", value: Double(done), total: Double(total))
        } else {
            ProgressView(russian ? "Перенос…" : "Transferring…")
        }
        if let added = model.draft?.added {
            Text(russian ? "Добавлено: \(added)" : "Added: \(added)")
        }
    }

    @FocusState private var searchFocused: Bool

    private func searchPanel(_ index: Int, row: DemoDraft.Row) -> some View {
        VStack(alignment: .leading) {
            Text("\(index + 1). \(label(row.source))").font(.headline).lineLimit(1)
            HStack {
                TextField(russian ? "Название или ссылка" : "Title or link", text: $model.query)
                    .focused($searchFocused)
                    .onSubmit { Task { await model.search() } }
                Button(russian ? "Найти" : "Search") { Task { await model.search() } }
                    .disabled(model.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button(russian ? "Скрыть" : "Hide") { model.openSearch(nil) }
            }
            switch model.searchState {
            case .idle: EmptyView()
            case .failed: Text(russian ? "Ошибка поиска. Повторите запрос." : "Search failed. Try again.")
            case .results(let results):
                if results.isEmpty {
                    Text(russian ? "Ничего не найдено" : "No results")
                } else {
                    Menu(russian ? "Выбрать из найденных (\(results.count))" : "Choose a result (\(results.count))") {
                        ForEach(results.indices, id: \.self) { i in
                            if let id = results[i].id, results[i].unavailable != true {
                                Button(label(results[i])) { Task { await model.decide(index, optionID: id) } }
                            }
                        }
                    }
                }
            }
        }
        .disabled(!model.canEdit)
        .id(index)
        .onAppear { searchFocused = true }
    }

    static func status(_ code: String, russian: Bool) -> String {
        switch code {
        case "matched": return russian ? "Совпадение" : "Matched"
        case "existing": return russian ? "Уже есть" : "Already present"
        case "review": return russian ? "Требует проверки" : "Needs review"
        case "missing": return russian ? "Не найдено точное совпадение" : "No exact match found"
        case "skipped": return russian ? "Пропущено пользователем" : "Skipped by user"
        case "unavailable": return russian ? "Недоступно" : "Unavailable"
        case "searchFailed": return russian ? "Ошибка поиска" : "Search failed"
        default: return code
        }
    }

    static func label(_ track: DemoDraft.Track) -> String {
        var parts = [[track.artist, track.title].filter { !$0.isEmpty }.joined(separator: " — ")]
        if let album = track.album, !album.isEmpty { parts.append(album) }
        if let ms = track.duration, ms > 0 { parts.append(String(format: "%d:%02d", ms / 60000, ms / 1000 % 60)) }
        return parts.joined(separator: " · ")
    }

    private func label(_ track: DemoDraft.Track) -> String { Self.label(track) }

    private func reviewRow(_ row: DemoDraft.Row, index: Int) -> some View {
        let title = "\(index + 1). \(label(row.source))"
        let choices = model.draft?.decisions ?? [:]
        let options = row.options.filter { $0.id != nil && $0.unavailable != true }
        return HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).fontWeight(.medium)
                Text(Self.status(row.status, russian: russian)).foregroundStyle(.secondary)
                if let choice = choices[String(index)] {
                    if let id = choice {
                        Text((russian ? "Выбрано · " : "Selected · ") +
                             (options.first { $0.id == id }.map(label) ?? id))
                    } else {
                        Text(russian ? "Пропущено" : "Skipped")
                    }
                } else if let match = row.match {
                    Text(label(match))
                }
            }
            Spacer()
            Menu(russian ? "Варианты" : "Options") {
                ForEach(options.indices, id: \.self) { i in
                    Button(label(options[i])) {
                        Task { await model.decide(index, optionID: options[i].id) }
                    }
                }
                Divider()
                Button(russian ? "Найти другой трек…" : "Find another track…") {
                    model.openSearch(index)
                }
                Button(russian ? "Пропустить" : "Skip") {
                    Task { await model.decide(index, optionID: nil) }
                }
            }
            .fixedSize()
            .accessibilityLabel(Text((russian ? "Варианты · " : "Options · ") + title))
            .disabled(!model.canEdit)
        }
        .padding(.vertical, 4)
    }
}
