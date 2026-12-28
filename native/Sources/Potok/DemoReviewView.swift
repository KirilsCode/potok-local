import SwiftUI

@MainActor
struct DemoReviewView: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var model: DemoReviewModel
    let selection: DemoSelection
    let russian: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(russian ? "Проверка совпадений" : "Review matches").font(.headline)
                Spacer()
                Button(russian ? "Обновить" : "Refresh") { Task { await model.load(selection) } }
                    .keyboardShortcut("r")
                    .disabled(model.phase == .loading || model.phase == .saving)
            }
            switch model.phase {
            case .loading:
                ProgressView(russian ? "Сопоставление…" : "Matching…")
            case .saving:
                ProgressView(russian ? "Сохранение…" : "Saving…")
            case .failed:
                Text(russian ? "Не удалось загрузить или сохранить решения. Нажмите «Обновить»."
                             : "Could not load or save decisions. Refresh to retry.")
            case .conflict:
                Text(russian ? "Черновик изменился. Данные обновлены. Повторите выбор."
                             : "Draft changed. Latest decisions loaded. Choose again.")
            case .ready:
                if model.draft?.error != nil {
                    Text(russian ? "Проверка завершилась с ошибкой." : "Review encountered an error.")
                } else if model.draft?.rows?.isEmpty == true {
                    Text(russian ? "Нет треков" : "No tracks")
                }
            }
            let rows = model.draft?.rows ?? []
            List(rows.indices, id: \.self) { index in
                reviewRow(rows[index], index: index)
            }
            .listStyle(.inset)
            HStack {
                Text(russian ? "Демо · Плейлисты не изменятся" : "Demo · Playlists stay unchanged")
                    .foregroundStyle(.secondary)
                Spacer()
                Button(russian ? "Закрыть" : "Close") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(model.phase == .saving)
            }
        }
        .padding()
        .frame(width: 560, height: 410)
        .interactiveDismissDisabled(model.phase == .saving)
        .task { await model.load(selection) }
    }

    private func status(_ code: String) -> String {
        switch code {
        case "matched": return russian ? "Совпадение" : "Matched"
        case "existing": return russian ? "Уже есть" : "Already present"
        case "review": return russian ? "Проверить" : "Needs review"
        case "missing": return russian ? "Не найдено" : "Not found"
        case "unavailable": return russian ? "Недоступно" : "Unavailable"
        case "searchFailed": return russian ? "Ошибка поиска" : "Search failed"
        default: return code
        }
    }

    private func label(_ track: DemoDraft.Track) -> String {
        "\(track.artist) — \(track.title)"
    }

    private func reviewRow(_ row: DemoDraft.Row, index: Int) -> some View {
        let title = "\(index + 1). \(label(row.source))"
        let choices = model.draft?.review?.choices ?? [:]
        let options = row.options.filter { $0.id != nil && $0.unavailable != true }
        return HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).fontWeight(.medium)
                Text(status(row.status)).foregroundStyle(.secondary)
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
