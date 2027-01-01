import Foundation
import XCTest
@testable import Potok

final class DemoReviewModelTests: XCTestCase {
    @MainActor
    func testReviewLabelsShowAvailableCandidateEvidence() throws {
        let data = Data(#"{"id":"test","title":"Song (Live)","artist":"Artist feat. Guest","duration":203000,"album":"Live album"}"#.utf8)
        let track = try JSONDecoder().decode(DemoDraft.Track.self, from: data)
        XCTAssertEqual(DemoReviewView.label(track), "Artist feat. Guest — Song (Live) · Live album · 3:23")
        XCTAssertEqual(DemoReviewView.status("review", russian: true), "Требует проверки")
        XCTAssertEqual(DemoReviewView.status("review", russian: false), "Needs review")
        XCTAssertEqual(DemoReviewView.status("missing", russian: true), "Не найдено точное совпадение")
        XCTAssertEqual(DemoReviewView.status("missing", russian: false), "No exact match found")
        let sparse = try JSONDecoder().decode(DemoDraft.Track.self, from: Data(#"{"title":"Song","artist":"Artist"}"#.utf8))
        XCTAssertEqual(DemoReviewView.label(sparse), "Artist — Song")
    }
    @MainActor
    func testRepeatedRowsAndConflictReload() async throws {
        let id = UUID()
        let option = DemoDraft.Track(id: "x", title: "One", artist: "P", unavailable: false)
        let rows = ["A", "B", "A"].map { key in
            DemoDraft.Row(source: .init(id: key, title: key, artist: "P", unavailable: false),
                          status: "review", match: nil, options: [option], error: nil)
        }
        var saved = DemoDraft(id: id, status: "ready", processed: 3, total: 3,
                              error: nil, rows: rows, reviewGeneration: 0, review: nil)
        var posts = 0
        var reads = 0
        let model = DemoReviewModel { request in
            let url = try XCTUnwrap(request.url)
            XCTAssertEqual(url.query, "demo=1")
            if url.path == "/api/drafts" {
                let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
                XCTAssertEqual(body["source"], "youtube")
                XCTAssertEqual(body["targetId"], "sp-slow")
                let preparing = DemoDraft(id: id, status: "preparing", processed: 0, total: nil,
                                          error: nil, rows: nil, reviewGeneration: 0, review: nil)
                return (try JSONEncoder().encode(preparing), 202)
            }
            if request.httpMethod == "GET" {
                reads += 1
                if reads == 3 { throw URLError(.notConnectedToInternet) }
                return (try JSONEncoder().encode(saved), 200)
            }
            posts += 1
            if posts == 3 {
                saved.review?.sequence = 3
                return (Data(), 409)
            }
            let review = try JSONDecoder().decode(DemoDraft.Review.self, from: XCTUnwrap(request.httpBody))
            XCTAssertEqual(review.sequence, posts)
            saved.review = review
            return (try JSONEncoder().encode(["sequence": review.sequence]), 200)
        }
        var input = DemoSelection()
        input.swapDirection()
        await model.load(input)
        XCTAssertEqual(model.phase, .ready)
        await model.decide(0, optionID: "x")
        await model.decide(2, optionID: nil)
        XCTAssertEqual(saved.review?.choices, ["0": "x", "2": nil])
        await model.decide(0, optionID: nil)
        XCTAssertEqual(model.phase, .conflict)
        XCTAssertEqual(model.draft?.review?.sequence, 3)
        XCTAssertEqual(posts, 3)
        await model.load(input)
        XCTAssertEqual(model.phase, .failed)
        XCTAssertFalse(model.canEdit)
        await model.load(input)
        XCTAssertEqual(model.phase, .ready)
        XCTAssertEqual(model.draft?.rows?.compactMap { $0.source.id }, ["A", "B", "A"])
        XCTAssertEqual(model.draft?.review?.choices, ["0": "x", "2": nil])
    }

    @MainActor
    func testSearchByOriginalPosition() async throws {
        let id = UUID()
        let source = DemoDraft.Track(id: "A", title: "One", artist: "P", unavailable: false)
        let hit = DemoDraft.Track(id: "y", title: "Two", artist: "Q", unavailable: false)
        var calls = 0
        let model = DemoReviewModel { request in
            if request.url?.path.hasSuffix("/search") == true {
                calls += 1
                XCTAssertEqual(request.url?.absoluteString,
                               "http://127.0.0.1:4317/api/drafts/\(id.uuidString.lowercased())/search?demo=1")
                XCTAssertEqual(request.httpMethod, "POST")
                let data = try XCTUnwrap(request.httpBody)
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
                XCTAssertEqual(body["index"] as? Int, 1)
                XCTAssertEqual(body["query"] as? String, "Two")
                switch calls {
                case 1: return (Data("[]".utf8), 200)
                case 2: return (Data(), 400)
                case 3: return (Data(), 409)
                default: return (try JSONEncoder().encode([hit]), 200)
                }
            }
            let rows = [0, 1].map { i in
                DemoDraft.Row(source: source, status: "missing", match: nil,
                              options: i == 1 && calls == 4 ? [hit] : [], error: nil)
            }
            let review = DemoDraft.Review(generation: 0, sequence: calls >= 3 ? 2 : 1,
                                          choices: ["0": nil], reviewed: [], bulk: [])
            let draft = DemoDraft(id: id, status: "ready", processed: 2, total: 2, error: nil,
                                  rows: rows, reviewGeneration: 0, review: review)
            return (try JSONEncoder().encode(draft), request.httpMethod == "POST" ? 202 : 200)
        }
        await model.load(DemoSelection())
        model.openSearch(1)
        model.query = " Two "
        await model.search()
        guard case .results(let empty) = model.searchState, empty.isEmpty else { return XCTFail() }
        await model.search()
        guard case .failed = model.searchState else { return XCTFail() }
        await model.search()
        XCTAssertEqual(model.phase, .conflict)
        XCTAssertEqual(model.draft?.review?.sequence, 2)
        await model.search()
        guard case .results(let hits) = model.searchState else { return XCTFail() }
        XCTAssertEqual(hits.first?.id, "y")
        XCTAssertEqual(model.draft?.rows?.map { $0.options.count }, [0, 1])
        let next = try XCTUnwrap(model.draft).deciding(at: 1, optionID: "y")
        XCTAssertEqual(next.choices, ["0": nil, "1": "y"])
        model.openSearch(0)
        guard case .idle = model.searchState else { return XCTFail() }
    }

    @MainActor
    func testApplyOnceAndRecoverBySnapshotOnly() async throws {
        let id = UUID()
        let track = DemoDraft.Track(id: "x", title: "One", artist: "P", unavailable: false)
        let row = DemoDraft.Row(source: track, status: "matched", match: track, options: [track], error: nil)
        var posts = 0
        var reads = 0
        let model = DemoReviewModel { request in
            var snapshot = DemoDraft(id: id, status: "ready", processed: 2, total: 2, error: nil,
                                     rows: [row, row], reviewGeneration: 0,
                                     review: .init(generation: 0, sequence: 1, choices: ["1": nil],
                                                   reviewed: [], bulk: []))
            if request.url?.path.hasSuffix("/apply") == true {
                posts += 1
                XCTAssertEqual(request.url?.query, "demo=1")
                let payload = try JSONDecoder().decode([String: [String: String?]].self,
                                                        from: XCTUnwrap(request.httpBody))
                XCTAssertEqual(payload["choices"], ["1": nil])
                snapshot = DemoDraft(id: id, status: "applying", processed: 2, total: 2,
                                     error: nil, rows: nil, reviewGeneration: 1, review: nil)
                snapshot.progress = .init(phase: "writing", done: 0, total: 1)
            } else if request.httpMethod == "GET" {
                reads += 1
                if reads == 1 { throw URLError(.timedOut) }
                snapshot = DemoDraft(id: id, status: "done", processed: 2, total: 2,
                                     error: nil, rows: [row, row], reviewGeneration: 1, review: nil)
                snapshot.added = 1
            }
            return (try JSONEncoder().encode(snapshot), request.httpMethod == "GET" ? 200 : 202)
        }
        await model.load(DemoSelection())
        XCTAssertEqual(model.draft?.selectedCount, 1)
        let task = Task { await model.apply() }
        await Task.yield()
        await model.apply()
        await task.value
        XCTAssertEqual(model.phase, .failed)
        XCTAssertEqual(model.draft?.progress?.total, 1)
        await model.apply()
        await model.load(DemoSelection())
        XCTAssertEqual(model.draft?.added, 1)
        XCTAssertFalse(model.canApply)
        XCTAssertEqual(posts, 1)
    }
}
