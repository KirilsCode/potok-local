#if DEBUG || POTOK_PREVIEW
import SwiftUI

@MainActor
struct AccountPreview: View {
    static func matchingQuotaHelp(_ ru: Bool) -> String {
        ru ? "При исчерпании квоты поиск остановлен. Проверьте квоты проекта; повторный поиск запускается вручную. Несохранённые решения черновика после перезапуска пропадут. Кэш уверенных результатов действует до 5 минут и не сохраняет ручные решения."
           : "Search stops when quota is exhausted. Check project quotas and restart manually. Unsaved draft decisions are lost on restart. The confident-result cache lasts up to 5 minutes and does not save manual decisions."
    }
    let api: AccountConnection
    let ru: Bool
    var imported: AccountConnection.LocalSource? = nil
    var compareCSV: ((AccountConnection.Preview) -> Void)? = nil
    @State private var targets: [AccountConnection.Playlist] = []
    @State private var target = ""
    @State private var searching: Int?
    @State private var query = ""
    @State private var hits: [String]?
    private var missing: Bool { imported == nil ? spotify.isEmpty || youtube.isEmpty : targets.isEmpty }
    @Environment(\.dismiss) private var dismiss
    @State private var spotify: [AccountConnection.Playlist] = []
    @State private var youtube: [AccountConnection.Playlist] = []
    @State private var sp = ""
    @State private var yt = ""
    @State var reverse = false
    @State private var loading = true
    @State private var draft: AccountConnection.Preview?
    @State private var failure: AccountConnection.Failure?
    @State private var running = false

    @State private var creating = false
    @State private var confirmation: AccountConnection.Confirmation?
    @State private var submitted = false
    @State private var stopTask: Task<Void, Never>?
    @State private var stopFailed = false
    @State private var paused = false
    @State private var matchingBusy = false
    @State private var checkpoint: AccountConnection.MatchingPause?
    @State private var nextSearch: String?
    @State private var verifying = false
    @State private var conflict = false
    @State private var csvCheckpointNotice: String?
    @State private var csvSkipOffer: AccountConnection.CSVSkipOffer?
    @State private var startWithCSVSkips: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(ru ? "Проверка переноса" : "Transfer review").font(.headline)
                Spacer()
                let matching = draft?.status == "preparing" && running
                Button(matching ? (ru ? "Отменить поиск" : "Cancel matching") : (ru ? "Закрыть" : "Close")) {
                    if matching, imported != nil, let draft {
                        guard stopTask == nil else { return }
                        loading = true
                        stopTask = Task {
                            do { checkpoint = try await api.cancelMatching(draft) }
                            catch { failure = error as? AccountConnection.Failure ?? .offline }
                            self.draft = nil
                            paused = true
                        }
                    } else { dismiss() }
                }.keyboardShortcut(.cancelAction)
                    .disabled(loading || (submitted && running))
            }
            if imported?.partial == true || draft?.importPartial == true {
                Text(ru ? "Неполный импорт. Запись заблокирована."
                        : "Partial import. Writing is blocked.")
            }
            if !submitted && draft == nil && failure == nil && !loading && !running &&
                (imported?.dest == .youtube || (imported == nil && !reverse && !spotify.isEmpty)) {
                HStack {
                    if !missing {
                        Button(ru ? "Обновить списки" : "Refresh lists") {
                            target = ""
                            yt = ""
                            sp = ""
                            Task { await load() }
                        }
                    }
                    Button(ru ? "Новый закрытый плейлист YouTube…" : "New private YouTube playlist…") { creating = true }
                }
                .sheet(isPresented: $creating) {
                    YouTubeTargetDialog(api: api, ru: ru) { item in
                        if imported != nil {
                            targets.removeAll { $0.id == item.id }
                            targets.append(item)
                            target = item.id
                        } else {
                            youtube.removeAll { $0.id == item.id }
                            youtube.append(item)
                            yt = item.id
                        }
                    }
                }
            }
            if missing {
                if !loading {
                    if failure == nil && imported != nil {
                        Text(ru ? "Нет доступных плейлистов цели." : "No accessible target playlists.")
                    } else if failure == nil { Text(ru ? "Нужны плейлисты обоих сервисов." : "Both services need accessible playlists.") }
                    Button(ru ? "Обновить" : "Refresh") { Task { await load() } }
                }
            } else {
                VStack {
                    if let imported {
                        picker(imported.kind.uppercased() + " → " + imported.dest.rawValue, targets, $target)
                        Text(imported.dest == .youtube && !imported.partial
                             ? (ru ? "Запись только после подтверждения." : "Writing requires confirmation.")
                             : (ru ? "Только сопоставление." : "Review only."))
                            .font(.caption)
                    } else {
                        Picker(ru ? "Направление" : "Direction", selection: $reverse) {
                            Text("Spotify → YouTube").tag(false)
                            Text("YouTube → Spotify").tag(true)
                        }.pickerStyle(.segmented)
                        picker("Spotify", spotify, $sp)
                        picker("YouTube", youtube, $yt)
                    }
                }
                .disabled(running || loading || submitted)
                .onChange(of: [sp, yt, target, String(reverse)]) { _ in
                    searching = nil; draft = nil; failure = nil; conflict = false
                    csvSkipOffer = nil; startWithCSVSkips = nil; csvCheckpointNotice = nil
                    if checkpoint?.targetId != target { checkpoint = nil }
                }
                if !submitted, draft == nil, !running, let imported, imported.kind == "csv",
                   imported.dest == .youtube, !imported.partial, !target.isEmpty {
                    HStack {
                        Button(ru ? "Проверить сохранённые пропуски" : "Check saved skips") {
                            loading = true; csvSkipOffer = nil; csvCheckpointNotice = nil
                            let sourceID = imported.id, selectedTarget = target
                            Task {
                                defer { loading = false }
                                do {
                                    let offer = try await api.csvSkipPreflight(imported, target:selectedTarget)
                                    guard self.imported?.id == sourceID, target == selectedTarget else { return }
                                    csvSkipOffer = offer
                                } catch {
                                    guard self.imported?.id == sourceID, target == selectedTarget else { return }
                                    csvCheckpointNotice = ru ? "Пропуски недоступны для этого CSV, аккаунта или цели. Старое сохранение можно обновить после обычного поиска." : "Skips are unavailable for this CSV, account or target. Older saves can be renewed after a normal search."
                                }
                            }
                        }
                        if let offer = csvSkipOffer {
                            Button(ru ? "Искать с пропусками (\(offer.count))" : "Search with skips (\(offer.count))") {
                                startWithCSVSkips = offer.ticket; nextSearch = nil; running = true
                            }
                            Button(ru ? "Отмена" : "Cancel") { csvSkipOffer = nil }
                        }
                    }.disabled(loading)
                    if let csvCheckpointNotice { Text(csvCheckpointNotice).font(.caption) }
                }
                if submitted {
                    if let draft {
                        Text(draft.id.uuidString + " · " + draft.targetId).font(.caption).textSelection(.enabled)
                        Button(ru ? "Сверить без записи…" : "Verify without writing…") { verifying = true }
                            .disabled(loading || running)
                            .sheet(isPresented: $verifying) {
                                AccountVerification(api: api, ru: ru, draftID: draft.id.uuidString, target: draft.targetId,
                                                    csvLabels: imported.flatMap { CSVReportLabels(draft:draft, source:$0) })
                            }
                    }
                    Button(ru ? "Обновить статус" : "Refresh status") { running = true }
                        .disabled(loading || running)
                } else if let draft, draft.status == "ready" {
                    if imported?.kind == "csv" && imported?.partial == false && draft.dest == "youtube" {
                        HStack {
                            Button(ru ? "Сохранить пропуски" : "Save skips") { saveOrRestoreCSVSkips(draft, restore:false) }
                            Button(ru ? "Восстановить пропуски" : "Restore skips") { saveOrRestoreCSVSkips(draft, restore:true) }
                        }.disabled(loading || running || failure != nil)
                        Text(ru ? "Нужны тот же CSV, аккаунт и цель. Кандидаты не сохраняются; после перезапуска остальные строки нужно искать заново."
                                : "Requires the same CSV, account and target. Candidates are not saved; other rows must be searched again after restart.")
                            .font(.caption)
                        if let csvCheckpointNotice { Text(csvCheckpointNotice).font(.caption) }
                    }
                    if reverse {
                        Text(ru ? "Владельцу приложения Personal нужен Premium, аккаунту — права на запись."
                                : "The Personal app owner needs Premium. Your account needs write access.")
                            .font(.caption)
                    }
                    if let compareCSV, draft.importPartial == false, draft.dest == "youtube" {
                        Button(ru ? "Сравнить с обновлённым CSV…" : "Compare updated CSV…") {
                            compareCSV(draft)
                            dismiss()
                        }.disabled(loading || running || failure != nil)
                    }
                    if imported?.partial != true && draft.selectedIDs != nil {
                        Button(ru ? "Проверить перенос…" : "Check transfer…") { prepare(draft) }
                            .disabled(loading || running || failure != nil)
                        if draft.dest == "youtube" {
                            Link(ru ? "Квоты проекта Google Cloud" : "Google Cloud project quotas",
                                 destination: URL(string: "https://console.cloud.google.com/iam-admin/quotas")!)
                        }
                    } else if draft.supportedDirection {
                        Text(ru ? "Выберите или пропустите каждый трек. Нужен хотя бы один выбор."
                                : "Choose or skip every track. Select at least one.")
                    }
                    Button(ru ? "Обновить черновик" : "Refresh draft") { running = true }
                        .disabled(loading || running)
                } else if matchingBusy {
                    Text(ru ? "Проверка ещё идёт. Обновите статус после остановки."
                            : "Matching is still running. Refresh after it stops.")
                    Button(ru ? "Обновить статус" : "Refresh status") {
                        if let imported { Task { await restoreMatching(imported) } }
                    }.disabled(loading)
                } else if !running && paused {
                    matchingRestart
                } else if !running {
                    Button(ru ? "Проверить совпадения" : "Preview matches") { running = true }
                        .disabled(imported == nil ? sp.isEmpty || yt.isEmpty : target.isEmpty)
                }
            }
            if loading { ProgressView().controlSize(.small) }
            if let failure {
                switch failure {
                case .busy: Text(ru ? "409 · Конфликт. Обновите статус." : "409 · Conflict. Refresh status.")
                case .offline: Text(ru ? "Нет ответа от движка." : "Engine did not respond.")
                case .malformed: Text(ru ? "Данные не прошли проверку." : "Response validation failed.")
                default: Text(AccountPlaylists.message(failure, ru: ru))
                }
                if !submitted && imported?.dest == .youtube {
                    switch failure {
                    case .http(429), .retryAfter:
                        Text(Self.matchingQuotaHelp(ru)).font(.caption)
                        Link(ru ? "Квоты проекта Google Cloud" : "Google Cloud project quotas",
                             destination: URL(string: "https://console.cloud.google.com/iam-admin/quotas")!)
                        if draft?.status == "ready" {
                            Button(ru ? "Вернуться к решениям" : "Return to decisions") { self.failure = nil }
                        }
                    default: EmptyView()
                    }
                }
                if submitted { Text(ru ? "Проверьте статус. Повторной отправки не будет."
                                       : "Check status. The request will not be sent again.") }
            } else if let draft {
                if conflict {
                    Text(ru ? "Конфликт. Показаны текущие решения. Изменение не применено."
                            : "Conflict. Showing current decisions. Your change was not applied.")
                }
                if let transfer = draft.transfer {
                    stopControls(draft, transfer)
                    transferStatus(transfer, draft.writeProgress)
                } else if submitted {
                    Text(ru ? "Статус переноса не подтверждён." : "Transfer status is unknown.")
                } else { results(draft) }
            }
            Spacer(minLength: 0)
        }
        .padding().frame(width: 540, height: 490)
        .interactiveDismissDisabled(loading || (submitted && running))
        .alert(item: $confirmation) { plan in
            let service = plan.destination == "spotify" ? "Spotify" : "YouTube"
            let name = (imported != nil ? targets : (plan.destination == "spotify" ? spotify : youtube)).first { $0.id == plan.target }?.name ?? ""
            let counts = ru ? "Выбрано \(plan.selected), уникальных \(plan.unique), пропущено \(plan.skipped)."
                            : "Selected \(plan.selected), unique \(plan.unique), skipped \(plan.skipped)."
            let estimate = plan.destination == "youtube" ? "\n" + YouTubeGuide.estimate(unique: plan.unique, ru: ru) : ""
            return Alert(title: Text(ru ? "Добавить треки в \(service)?" : "Add tracks to \(service)?"),
                         message: Text("\(name) · \(plan.target)\n\(counts)\(estimate)"),
                         primaryButton: .default(Text(ru ? "Добавить" : "Add")) { submit(plan) },
                         secondaryButton: .cancel(Text(ru ? "Отмена" : "Cancel")))
        }
        .task { await load() }
        .onChange(of: imported?.id) { _ in csvSkipOffer = nil; startWithCSVSkips = nil; csvCheckpointNotice = nil }
        .onDisappear {
            if stopTask == nil, let draft, draft.status == "preparing" {
                Task { _ = try? await api.cancelMatching(draft) }
            }
        }
        .task(id: running) { if running { await preview() } }
    }

    private func picker(_ name: String, _ lists: [AccountConnection.Playlist], _ selection: Binding<String>) -> some View {
        Picker(name, selection: selection) {
            Text(ru ? "Выберите плейлист" : "Choose a playlist").tag("")
            ForEach(lists) { Text($0.name).tag($0.id) }
        }
    }

    @ViewBuilder private func results(_ draft: AccountConnection.Preview) -> some View {
        if draft.status == "partial" {
            let target = draft.targetExpected != nil
            let label = target ? (ru ? "Цель" : "Target") : (ru ? "Источник" : "Source")
            let expected = target ? draft.targetExpected : draft.sourceExpected
            let received = target ? draft.targetReceived : draft.sourceReceived
            Text(ru ? "Неполное чтение. Сопоставление остановлено." : "Incomplete read. Matching stopped.")
            if let received, let expected { Text("\(label) · \(received) / \(expected)") }
        } else if draft.status == "preparing" {
            if draft.progress?.phase == "matching", let total = draft.total, total > 0 {
                ProgressView(value: Double(draft.processed), total: Double(total)) {
                    Text(ru ? "Сопоставление · \(draft.processed) из \(total)" : "Matching · \(draft.processed) of \(total)")
                        .monospacedDigit()
                }
                if let eta = draft.matchingETA {
                    Text(ru ? "Осталось около \(eta) с" : "About \(eta) s remaining").foregroundStyle(.secondary)
                }
            } else {
                switch draft.progress?.phase {
                case "reading": Text(ru ? "Чтение источника…" : "Reading source…")
                case "readingTarget": Text(ru ? "Чтение цели…" : "Reading target…")
                default: Text(ru ? "Проверка плейлистов…" : "Checking playlists…")
                }
            }
        } else if let rows = draft.rows {
            if rows.isEmpty { Text(ru ? "Нет треков" : "No tracks") }
            List(rows, id: \.position) { row in
                VStack(alignment: .leading) {
                    Text("\(row.originalPosition ?? row.position ?? 0). \(label(row.source))").bold()
                    Text(DemoReviewView.status(row.status, russian: ru)).foregroundStyle(.secondary)
                    if let position = row.position {
                        switch draft.decision(at: position) {
                        case .selected(let id):
                            if let chosen = row.options.first(where: { $0.id == id }) {
                                Text((ru ? "Выбрано · " : "Selected · ") + label(chosen))
                            }
                        case .skipped: Text(ru ? "Пропущено" : "Skipped")
                        case nil:
                            if let match = row.match { Text("→ " + label(match)) }
                        }
                        if imported != nil && searching == position {
                            searchControls(draft, row, position)
                        }
                        Menu(ru ? "Изменить" : "Edit") {
                            if imported != nil {
                                Button(ru ? "Поиск…" : "Search…") {
                                    query = [row.source.artist, row.source.title].filter { !$0.isEmpty }.joined(separator: " — ")
                                    hits = nil
                                    searching = position
                                }
                            }
                            ForEach(row.options.indices, id: \.self) { index in
                                let option = row.options[index]
                                if let id = option.id, option.unavailable != true {
                                    Button(label(option)) { decide(draft, position, id) }
                                }
                            }
                            Button(ru ? "Пропустить" : "Skip") { decide(draft, position, nil) }
                        }
                        .disabled(loading || running || draft.revision == nil)
                    }
                }.accessibilityElement(children: .contain)
            }
        }
    }

    @ViewBuilder private func searchControls(_ snapshot: AccountConnection.Preview,
                                              _ row: DemoDraft.Row, _ position: Int) -> some View {
        HStack {
            TextField(ru ? "Запрос" : "Query", text: $query).onChange(of: query) { _ in hits = nil }
            Button(ru ? "Найти" : "Find") {
                loading = true
                hits = nil
                Task {
                    defer { loading = false }
                    do {
                        let result = try await api.searchImport(snapshot, position: position, query: query)
                        draft = result.0
                        hits = result.1
                    } catch { failure = error as? AccountConnection.Failure ?? .offline }
                }
            }.disabled(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || query.utf8.count > 180)
        }.disabled(loading || running)
        if let hits {
            if hits.isEmpty { Text(ru ? "Ничего не найдено" : "No results") }
            ForEach(hits, id: \.self) { id in
                if let option = row.options.first(where: { $0.id == id }) {
                    Button(label(option)) { decide(snapshot, position, id) }.disabled(loading || running)
                }
            }
        }
    }

    private func label(_ track: DemoDraft.Track) -> String {
        DemoReviewView.label(track)
    }

    private func restoreMatching(_ source: AccountConnection.LocalSource) async {
        loading = true
        defer { loading = false }
        checkpoint = nil
        matchingBusy = false
        paused = true
        do {
            checkpoint = try await api.restoreMatching(source, targets: targets.map(\.id))
            if let id = checkpoint?.targetId { target = id }
            paused = checkpoint != nil
        } catch AccountConnection.Failure.busy {
            matchingBusy = true
        } catch { /* Unknown or stale: only an explicit fresh start is safe. */ }
    }

    private func load() async {
        loading = true
        failure = nil
        defer { loading = false }
        do {
            if let imported {
                targets = []
                checkpoint = nil
                targets = try await api.playlists(imported.dest)
                if imported.dest == .youtube && !imported.partial && draft == nil && !running {
                    await restoreMatching(imported)
                }
                return
            }
            spotify = try await api.playlists(.spotify)
            youtube = try await api.playlists(.youtube)
        } catch { failure = error as? AccountConnection.Failure ?? .offline }
    }

    private func decide(_ snapshot: AccountConnection.Preview, _ position: Int, _ id: String?) {
        guard !loading, !running, draft?.id == snapshot.id, draft?.revision == snapshot.revision else { return }
        loading = true
        conflict = false
        Task {
            defer { loading = false }
            do {
                let result = try await api.decide(snapshot, position: position, candidateID: id)
                draft = result.0
                conflict = result.1
            } catch { failure = error as? AccountConnection.Failure ?? .offline }
        }
    }

    private func saveOrRestoreCSVSkips(_ snapshot: AccountConnection.Preview, restore: Bool) {
        guard !loading, !running, draft?.id == snapshot.id, draft?.revision == snapshot.revision else { return }
        loading = true; csvCheckpointNotice = nil
        Task {
            defer { loading = false }
            do {
                let (fresh, count) = try await api.csvCheckpoint(snapshot, restore:restore)
                draft = fresh
                csvCheckpointNotice = restore ? (ru ? "Восстановлено пропусков: \(count)" : "Skips restored: \(count)")
                                              : (ru ? "Сохранено пропусков: \(count)" : "Skips saved: \(count)")
            } catch {
                csvCheckpointNotice = ru ? "Не удалось восстановить или сохранить. Проверьте CSV, аккаунт и цель; существующие решения не заменяются."
                                         : "Could not save or restore. Check the CSV, account and target; existing decisions are not replaced."
            }
        }
    }

    private func prepare(_ snapshot: AccountConnection.Preview) {
        guard !loading, !running, !submitted else { return }
        loading = true
        Task {
            defer { loading = false }
            do { confirmation = try await api.preflight(snapshot) }
            catch { failure = error as? AccountConnection.Failure ?? .offline }
        }
    }

    private func submit(_ plan: AccountConnection.Confirmation) {
        guard !submitted, !loading, !running, draft?.id == plan.id,
              draft?.revision == plan.revision, draft?.dest == plan.destination,
              (imported != nil ? target : (reverse ? sp : yt)) == plan.target else { return }
        submitted = true
        loading = true
        Task {
            defer { loading = false }
            do { try await plan.submit(); running = true }
            catch { failure = error as? AccountConnection.Failure ?? .offline }
        }
    }

    @ViewBuilder private func stopControls(_ draft: AccountConnection.Preview,
                                           _ transfer: AccountConnection.Preview.Transfer) -> some View {
        if transfer.status == .applying && draft.stopRequested != true {
            Button(ru ? "Остановить после текущего пакета" : "Stop after current batch") {
                guard stopTask == nil, !loading else { return }
                stopFailed = false
                stopTask = Task {
                    do { try await api.stopTransfer(draft) }
                    catch { stopFailed = true }
                }
            }.disabled(loading || stopTask != nil)
            if stopFailed { Text(ru ? "Остановка не подтверждена." : "Stop not confirmed.") }
        }
        if draft.stopRequested == true {
            Text(transfer.active ? (ru ? "Остановка…" : "Stopping…")
                 : (ru ? "Остановлено. Сверьте цель." : "Stopped. Verify the target."))
        }
    }

    @ViewBuilder private func transferStatus(_ state: AccountConnection.Preview.Transfer,
                                             _ progress: AccountConnection.Preview.Progress?) -> some View {
        switch state.status {
        case .validating: Text(ru ? "Проверка доступа…" : "Checking access…")
        case .applying: Text(ru ? "Перенос…" : "Transferring…")
        case .done: Text(ru ? "Перенос завершён" : "Transfer complete")
        case .partial: Text(ru ? "Перенесено частично" : "Partially transferred")
        case .failed: Text(ru ? "Не удалось начать перенос" : "Transfer failed to start")
        case .unverified: Text(ru ? "Результат не подтверждён" : "Result unverified")
        }
        if let added = state.added { Text((ru ? "Добавлено · " : "Added · ") + String(added)) }
        if let progress {
            Text(ru ? "Ответов \(progress.responded) из \(progress.attempted) отправленных"
                    : "Responses \(progress.responded) of \(progress.attempted) sent")
        }
        if let seconds = state.retryAfter { Text(AccountPlaylists.message(.retryAfter(seconds), ru: ru)) }
        else if state.code == 429 {
            Text(ru ? "429 · Проверьте квоты проекта и подождите. Перед продолжением сверьте цель."
                    : "429 · Check project quotas and wait. Verify the target before continuing.")
        } else if state.code == 403 && imported?.dest == .youtube {
            Text(ru ? "403 · Проверьте YouTube Data API v3, разрешения и владельца плейлиста."
                    : "403 · Check YouTube Data API v3, permissions and playlist ownership.")
        } else if state.code == 403 {
            Text(ru ? "403 · Проверьте Premium, права доступа и владельца плейлиста."
                    : "403 · Check Premium, permissions and playlist ownership.")
        }
        else if let code = state.code { Text("HTTP " + String(code)) }
    }

    private var matchingRestart: some View {
        TimelineView(.periodic(from: .now, by: 1)) { clock in
            VStack(alignment: .leading) {
                if let checkpoint, checkpoint.available(at: clock.date),
                   let saved = checkpoint.saved, let remaining = checkpoint.remaining,
                   let expires = checkpoint.expires {
                    let time = Date(timeIntervalSince1970: expires / 1000).formatted(date: .omitted, time: .standard)
                    Text(ru ? "Уверенных совпадений сохранено: \(saved). Осталось проверить: \(remaining)."
                            : "Confident matches saved: \(saved). Still to check: \(remaining).")
                    Text(ru ? "До \(time) · 5 минут с начала поиска" : "Until \(time) · 5 minutes from search start").font(.caption)
                    Button(ru ? "Продолжить сопоставление" : "Continue matching") {
                        nextSearch = checkpoint.id.uuidString.lowercased()
                        running = true
                    }.keyboardShortcut(.defaultAction)
                } else {
                    Text(ru ? "Продолжение недоступно. Проверьте импорт, аккаунт и цель. Срок хранения — 5 минут."
                            : "Cannot continue. Check the import, account and target. Results expire after 5 minutes.")
                    Button(ru ? "Начать заново" : "Start over") {
                        nextSearch = "fresh"
                        running = true
                    }.keyboardShortcut(.defaultAction)
                }
            }
            .disabled(loading || running || target.isEmpty)
        }
    }

    private func preview() async {
        let restart = nextSearch
        let restoreSkips = startWithCSVSkips
        startWithCSVSkips = nil
        csvSkipOffer = nil
        nextSearch = nil
        paused = false
        checkpoint = nil
        if !submitted && draft?.status != "ready" { draft = nil }
        conflict = false
        failure = nil
        defer { loading = false; running = false }
        do {
            repeat {
                try Task.checkCancellation()
                loading = true
                if let imported {
                    draft = try await api.preview(imported: imported, target: target, id: draft?.id, resumeId: restart, restoreSkips: restoreSkips)
                } else {
                    draft = try await api.preview(source: reverse ? .youtube : .spotify,
                                                  spotify: sp, youtube: yt, id: draft?.id)
                }
                loading = false
                if draft?.status != "preparing" && draft?.transfer?.active != true { return }
                try await Task.sleep(for: .seconds(1))
                // Serialize the next poll behind a user-initiated stop on the same pipe.
                await stopTask?.value
                if paused { stopTask = nil; return }
                if stopFailed { stopTask = nil }
            } while true
        } catch {
            if imported != nil && !submitted && draft?.status != "ready" {
                paused = true
                draft = nil
            }
            failure = error as? AccountConnection.Failure ?? .offline
        }
    }
}

@MainActor
private struct YouTubeTargetDialog: View {
    let api: AccountConnection
    let ru: Bool
    let select: (AccountConnection.Playlist) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var plan: AccountConnection.TargetTicket?
    @State private var busy = false
    @State private var attempted = false
    @State private var failure: AccountConnection.Failure?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ru ? "Закрытый плейлист YouTube" : "Private YouTube playlist").font(.headline)
            if let plan {
                Text("«\(plan.name)» · \(plan.channel)")
                if !attempted {
                    Text(ru ? "Создать пустой плейлист на этом канале? Подтвердите в течение двух минут. Добавление треков потребует отдельного подтверждения."
                            : "Create an empty playlist on this channel? Confirm within two minutes. Adding tracks requires separate approval.")
                }
            } else {
                TextField(ru ? "Название" : "Name", text: $name)
            }
            if let failure {
                if failure == .busy || (attempted && [AccountConnection.Failure.offline, .malformed, .http(502), .http(503), .http(504)].contains(failure)) {
                    Text(ru ? "Создание не подтверждено. Закройте окно и обновите списки. Не повторяйте запрос."
                            : "Creation unconfirmed. Close this dialog and refresh lists. Do not resubmit.")
                } else if failure == .malformed && !attempted {
                    Text(ru ? "Проверьте или сократите название." : "Check or shorten the name.")
                } else {
                    Text(AccountPlaylists.message(failure, ru: ru))
                }
            }
            HStack {
                if busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(ru ? "Закрыть" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                if !attempted {
                    Button(plan == nil ? (ru ? "Проверить канал" : "Check channel") : (ru ? "Создать" : "Create")) {
                        guard !busy else { return }
                        busy = true
                        failure = nil
                        Task {
                            defer { busy = false }
                            do {
                                if let plan {
                                    attempted = true
                                    let item = try await api.createTarget(plan)
                                    select(item)
                                    dismiss()
                                } else { plan = try await api.prepareTarget(name) }
                            } catch { failure = error as? AccountConnection.Failure ?? .offline }
                        }
                    }.disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }.padding().frame(width: 400).disabled(busy).interactiveDismissDisabled(busy)
    }
}
#endif
