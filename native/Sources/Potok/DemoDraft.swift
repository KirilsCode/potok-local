import Foundation

struct DemoDraft: Codable {
    struct Track: Codable {
        let id: String?
        let title: String
        let artist: String
        let unavailable: Bool?
        let duration: Int?
        let album: String?

        init(id: String?, title: String, artist: String, unavailable: Bool?, duration: Int? = nil, album: String? = nil) {
            self.id = id; self.title = title; self.artist = artist; self.unavailable = unavailable
            self.duration = duration; self.album = album
        }
    }

    struct Row: Codable {
        var originalPosition: Int?
        var position: Int?
        let source: Track
        let status: String
        let match: Track?
        let options: [Track]
        let error: String?
    }

    struct Review: Codable {
        let generation: Int
        var sequence: Int
        var choices: [String: String?]
        var reviewed: [Int]
        var bulk: [Int]
        var position: Int?
    }

    let id: UUID
    let status: String
    let processed: Int
    let total: Int?
    let error: String?
    let rows: [Row]?
    let reviewGeneration: Int
    var review: Review?
    struct Progress: Codable {
        let phase: String
        let done: Int?
        let total: Int?
    }
    var progress: Progress?
    var targetId: String?
    var canResume: Bool?
    var stopRequested: Bool?
    var unverified: [Int] {
        guard let outcomes, outcomes.count == rows?.count else { return [] }
        return outcomes.indices.filter { outcomes[$0] == "unverified" }
    }
    var added: Int?
    struct Event: Codable { let id: String?; let error: String?; let requestedIds: [String]? }
    var events: [Event]?
    var outcomes: [String]?
    var choices: [String: String?]?

    var decisions: [String: String?] { review?.choices ?? choices ?? [:] }
    var selectedCount: Int {
        guard let rows else { return 0 }
        let selected = decisions
        return rows.indices.filter { (selected[String($0)] ?? rows[$0].match?.id) != nil }.count
    }

    // Keep original array offsets when filtering or sorting repeated recordings.
    func deciding(at index: Int, optionID: String?) throws -> Review {
        guard ["ready", "paused", "partial"].contains(status),
              let rows, rows.indices.contains(index) else { throw DemoAPI.Failure.invalidDecision }
        if let optionID, !rows[index].options.contains(where: {
            $0.id == optionID && $0.unavailable != true
        }) { throw DemoAPI.Failure.invalidDecision }
        var next = review ?? Review(generation: reviewGeneration, sequence: 0,
                                    choices: [:], reviewed: [], bulk: [], position: nil)
        guard next.generation == reviewGeneration, (0..<9_007_199_254_740_991).contains(next.sequence)
        else { throw DemoAPI.Failure.invalidResponse }
        next.sequence += 1
        // updateValue retains an explicit JSON null for a skip.
        next.choices.updateValue(optionID, forKey: String(index))
        next.bulk.removeAll { $0 == index }
        next.position = index
        return next
    }
}
