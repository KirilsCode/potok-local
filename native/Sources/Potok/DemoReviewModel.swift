import SwiftUI

@MainActor
final class DemoReviewModel: ObservableObject {
    enum Phase { case loading, saving, applying, searching, ready, conflict, failed }
    @Published private(set) var phase = Phase.loading
    @Published private(set) var draft: DemoDraft?
    enum Search { case idle, results([DemoDraft.Track]), failed }
    @Published private(set) var searchState = Search.idle
    @Published private(set) var searchIndex: Int?
    @Published var query = "" {
        didSet { searchState = .idle }
    }

    func openSearch(_ index: Int?) {
        guard !busy else { return }
        searchIndex = index
        query = ""
        if let index, let rows = draft?.rows, rows.indices.contains(index) {
            query = [rows[index].source.title, rows[index].source.artist].joined(separator: " ")
        }
    }

    func search() async {
        guard !busy, canEdit, let index = searchIndex, let current = draft else { return }
        busy = true
        defer { busy = false }
        phase = .searching
        searchState = .idle
        do {
            let api = try DemoAPI(port: port, transport: transport)
            do {
                let results = try await api.search(current, at: index, query: query)
                draft = try await api.snapshot(current.id)
                searchState = .results(results)
                phase = .ready
            } catch DemoAPI.Failure.conflict(_) {
                phase = .loading
                draft = try await api.snapshot(current.id)
                phase = .conflict
            }
        } catch {
            searchState = .failed
            phase = phase == .loading ? .failed : .ready
        }
    }

    private var selection: DemoSelection?
    private let port: Int
    private let transport: DemoAPI.Transport?
    private var busy = false

    init(port: Int = 4317, transport: DemoAPI.Transport? = nil) {
        self.port = port
        self.transport = transport
    }

    @Published private(set) var submitted = false
    var canApply: Bool {
        guard !submitted, phase == .ready, let draft else { return false }
        return draft.status == "ready" && draft.error == nil && draft.selectedCount > 0
    }

    func apply() async {
        guard !busy, canApply, let current = draft else { return }
        busy = true
        defer { busy = false }
        submitted = true
        phase = .applying
        searchIndex = nil
        do {
            let api = try DemoAPI(port: port, transport: transport)
            do {
                draft = try await api.apply(current)
            } catch DemoAPI.Failure.conflict(_) {
                draft = try await api.snapshot(current.id)
                if draft?.status == "ready" { phase = .conflict; return }
            }
            try await followTransfer(api)
        } catch { phase = .failed }
    }

    private func followTransfer(_ api: DemoAPI) async throws {
        phase = .applying
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(30)
        while let current = draft, current.status == "applying" {
            guard clock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(300))
            draft = try await api.snapshot(current.id)
        }
        guard let draft, ["done", "partial", "paused"].contains(draft.status)
        else { throw DemoAPI.Failure.invalidResponse }
        phase = .ready
    }

    var canEdit: Bool {
        guard !submitted else { return false }
        guard let draft, phase == .ready || phase == .conflict else { return false }
        return ["ready", "paused", "partial"].contains(draft.status)
    }

    func load(_ input: DemoSelection) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        phase = .loading
        searchState = .idle
        if input != selection {
            searchIndex = nil
            submitted = false
            selection = input
            draft = nil
        }
        do {
            let api = try DemoAPI(port: port, transport: transport)
            if let id = draft?.id {
                draft = try await api.snapshot(id)
            } else {
                draft = try await api.preview(source: input.spotifyFirst ? .spotify : .youtube,
                                              sourceId: input.sourceID,
                                              dest: input.spotifyFirst ? .youtube : .spotify,
                                              targetId: input.destinationID)
            }
            if submitted || draft?.status == "applying" {
                submitted = true
                try await followTransfer(api)
                return
            }
            let clock = ContinuousClock()
            let deadline = clock.now + .seconds(30)
            while let current = draft, current.status == "preparing" {
                guard clock.now < deadline else { throw URLError(.timedOut) }
                try await Task.sleep(for: .milliseconds(400))
                draft = try await api.snapshot(current.id)
            }
            guard draft?.rows != nil else { throw DemoAPI.Failure.invalidResponse }
            phase = .ready
        } catch { phase = .failed }
    }

    func decide(_ index: Int, optionID: String?) async {
        guard !busy, canEdit, var current = draft else { return }
        busy = true
        defer { busy = false }
        phase = .saving
        searchState = .idle
        do {
            let api = try DemoAPI(port: port, transport: transport)
            do {
                current.review = try await api.decide(current, at: index, optionID: optionID)
                draft = current
                phase = .ready
            } catch DemoAPI.Failure.conflict(_) {
                draft = try await api.snapshot(current.id)
                phase = .conflict
            }
        } catch { phase = .failed }
    }
}
