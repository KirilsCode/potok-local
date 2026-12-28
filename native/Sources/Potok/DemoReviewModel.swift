import SwiftUI

@MainActor
final class DemoReviewModel: ObservableObject {
    enum Phase { case loading, saving, ready, conflict, failed }
    @Published private(set) var phase = Phase.loading
    @Published private(set) var draft: DemoDraft?
    private var selection: DemoSelection?
    private let transport: DemoAPI.Transport?
    private var busy = false

    init(transport: DemoAPI.Transport? = nil) { self.transport = transport }

    var canEdit: Bool {
        guard let draft, phase == .ready || phase == .conflict else { return false }
        return ["ready", "paused", "partial"].contains(draft.status)
    }

    func load(_ input: DemoSelection) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        phase = .loading
        if input != selection {
            selection = input
            draft = nil
        }
        do {
            let api = try DemoAPI(port: 4317, transport: transport)
            if let id = draft?.id {
                draft = try await api.snapshot(id)
            } else {
                draft = try await api.preview(source: input.spotifyFirst ? .spotify : .youtube,
                                              sourceId: input.sourceID,
                                              dest: input.spotifyFirst ? .youtube : .spotify,
                                              targetId: input.destinationID)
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
        do {
            let api = try DemoAPI(port: 4317, transport: transport)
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
