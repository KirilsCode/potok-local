import Foundation
import SwiftUI
@testable import Potok

@MainActor
final class SubsetWindowFixture: ObservableObject {
    let root: URL
    let draft: AccountConnection.Preview
    let source = UUID().uuidString.lowercased()
    let ids = Dictionary(uniqueKeysWithValues:(1...12).map { ($0,String(format:"rightvid%03d",$0)) })
    lazy var rows = (1...12).map { AccountProcess.CSVRow(importId:source, partial:false,
        row:$0+1, position:$0, title:"Cut\($0)", artist:"Fixture", ids:[:], unavailable:false) }
    @Published private(set) var accepted: [Int] = []
    @Published private(set) var running = false
    @Published var finished = false
    private(set) var starts: [[Int]] = []
    private(set) var stops = 0
    private(set) var historyOpened = false
    private var nonce: String?
    private var run: String?
    private var selected: [Int] = []
    private var deadline: Double = 0

    init() throws {
        draft = try JSONDecoder().decode(AccountConnection.Preview.self, from:Data("""
        {"id":"\(UUID())","source":"csv","sourceId":"old","dest":"youtube","targetId":"PL_fixture",
         "importPartial":false,"status":"ready","processed":12,"revision":3}
        """.utf8))
        root = FileManager.default.temporaryDirectory.appendingPathComponent("PotokSubset-" + UUID().uuidString)
        try FileManager.default.createDirectory(at:root, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
    }

    var missing: [Int:String] { ids.filter { !accepted.contains($0.key) } }

    private func items(_ positions: [Int]) -> [[String:Any]] {
        positions.map { ["position":$0, "id":ids[$0]!] }
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        guard request.url?.path == "/api/preview/" + draft.id.uuidString.lowercased() + "/delta",
              request.httpMethod == "POST", let payload = request.httpBody,
              let body = try JSONSerialization.jsonObject(with:payload) as? [String:Any],
              body["sourceId"] as? String == source, body["targetId"] as? String == draft.targetId,
              body["revision"] as? Int == 3, body["missingOnly"] as? Bool == true else {
            throw AccountConnection.Failure.forbidden
        }
        let action = body["syncAction"] as? String
        let confirmed = body["confirmed"] as? Bool == true
        let valid = nonce != nil && body["confirmation"] as? String == nonce &&
            deadline > Date().timeIntervalSince1970 * 1000
        var output: [String:Any] = [:]
        switch action {
        case nil where !running, "prepare" where !running:
            if action == "prepare" {
                selected = []
                run = nil
                nonce = UUID().uuidString
                deadline = Date().addingTimeInterval(120).timeIntervalSince1970 * 1000
            }
            output = ["readOnly":true,"sourceId":source,"targetId":draft.targetId,"revision":3,"total":12,
                      "missing":items(missing.keys.sorted()),
                      "rows":(1...12).map { ["position":$0,"reason":accepted.contains($0) ? "existing" : "missing"] as [String:Any] }]
        case "subset" where valid && run == nil:
            let choices = body["ids"] as? [String] ?? []
            selected = missing.keys.sorted().filter { choices.contains(ids[$0]!) }
            guard (1...10).contains(choices.count), choices.count == selected.count else {
                throw AccountConnection.Failure.malformed
            }
            nonce = UUID().uuidString
            output = ["readOnly":true,"missing":items(selected)]
        case "reserve" where valid && confirmed && run == nil && (1...10).contains(missing.count):
            selected = missing.keys.sorted()
            fallthrough
        case "subset-reserve" where valid && confirmed && run == nil && !selected.isEmpty:
            let reserved = UUID().uuidString.lowercased()
            run = reserved
            nonce = UUID().uuidString
            output = ["readOnly":true,"reserved":true,"run":reserved,"missing":items(selected)]
        case "start" where valid && confirmed && run != nil && (body["run"] as? String) == run:
            nonce = nil
            starts.append(selected)
            accepted.append(contentsOf:selected)
            try JSONEncoder().encode(starts).write(to:root.appendingPathComponent("journal.json"), options:.atomic)
            running = true
            output = ["run":run!,"running":true]
        case "status" where run != nil && (body["run"] as? String) == run:
            // Keep the first batch visible until the operator exercises Stop.
            if starts.count == 2 { running = false }
            output = ["run":run!,"running":running,"targetId":draft.targetId,"revision":3,
                      "rows":selected.map { ["position":$0,"status":"accepted"] as [String:Any] }]
        case "stop" where running && (body["run"] as? String) == run:
            stops += 1
            running = false
            output = ["run":run!,"stopRequested":true]
        default: return (Data("{}".utf8),409)
        }
        if let nonce, action != nil { output["confirmation"] = nonce; output["expires"] = deadline }
        return (try JSONSerialization.data(withJSONObject:output),200)
    }

    func history() throws -> [[Int]] {
        let batches = try JSONDecoder().decode([[Int]].self, from:Data(contentsOf:root.appendingPathComponent("journal.json")))
        historyOpened = true
        return batches
    }
}

@MainActor
struct SubsetFixtureWindow: View {
    @ObservedObject var fixture: SubsetWindowFixture
    let api: AccountConnection
    let panel: AccountPanel
    @State private var planVersion = 0
    @State private var plan: [Int:String] = [:]
    @State private var saved: [[Int]] = []
    @State private var failed = false

    var body: some View {
        VStack(alignment:.leading, spacing:12) {
            HStack {
                Button("Refresh fixture plan") { plan = fixture.missing; planVersion += 1 }
                    .disabled(fixture.running)
                Button("Read fixture journal") {
                    do { saved = try fixture.history() }
                    catch { failed = true }
                }.disabled(fixture.accepted.isEmpty || fixture.running)
                Button("Finish") { fixture.finished = true }
            }
            Text("Accepted by fixture: \(fixture.accepted.count)")
            if failed { Text("Could not read the fixture journal.") }
            ForEach(saved.indices, id:\.self) { index in
                Text("Batch \(index+1): " + saved[index].map(String.init).joined(separator:", "))
            }
            CSVSyncControls(api:api, panel:panel, draft:fixture.draft, rows:fixture.rows, ids:plan,
                            account:"Synthetic", accountGeneration:0, ru:false)
                .id(planVersion)
            Spacer()
        }.padding().frame(minWidth:580, minHeight:520)
            .onAppear { plan = fixture.missing }
    }
}
