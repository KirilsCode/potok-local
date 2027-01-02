import XCTest
import SwiftUI
@testable import Potok

final class AccountConnectionTests: XCTestCase {
    @MainActor
    func testLostSubsetReserveRecoversThroughHistoryAndRequiresFreshConsent() async throws {
        let run = UUID(), parent = UUID(), source = UUID(), parentSource = UUID()
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from: Data("""
        {"id":"\(parent)","source":"csv","sourceId":"\(parentSource)","dest":"youtube","targetId":"PL_ok",
         "importPartial":false,"status":"ready","processed":12,"revision":3}
        """.utf8))
        let rows = (1...12).map { AccountProcess.CSVRow(importId:source.uuidString, partial:false,
            row:$0+1, position:$0, title:"Fixture", artist:"", ids:[:], unavailable:false) }
        let ids = Dictionary(uniqueKeysWithValues:(1...12).map { ($0,String(format:"rightvid%03d",$0)) })
        let all = (1...12).map { ["position":$0,"id":ids[$0]!] as [String:Any] }
        let states = (1...12).map { ["position":$0,"reason":"missing"] as [String:Any] }
        let deadline = Date().addingTimeInterval(60).timeIntervalSince1970 * 1000
        let history = try JSONDecoder().decode(AccountProcess.History.self, from:Data("""
        {"incomplete":false,"entries":[],"sync":{"run":"\(run)","parentId":"\(parent)",
         "parentSourceId":"\(parentSource)","sourceId":"\(source)","subset":true,"targetId":"PL_ok","revision":3,
         "rows":[{"position":1,"id":"rightvid001","status":"notSent"},{"position":10,"id":"rightvid010","status":"notSent"}]}}
        """.utf8))
        var actions:[String] = []
        var cancelled = false
        let api = try AccountConnection(port:4317, transport:{ request in
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with:try XCTUnwrap(request.httpBody)) as? [String:Any])
            let action = try XCTUnwrap(body["syncAction"] as? String)
            actions.append(action)
            let result:[String:Any]
            switch action {
            case "prepare": result = ["readOnly":true,"sourceId":source.uuidString,"targetId":"PL_ok","total":12,"revision":3,
                "confirmation":"first","expires":deadline,"missing":all,"rows":states]
            case "subset": result = ["readOnly":true,"confirmation":"second","expires":deadline-1,"missing":[all[0],all[9]]]
            case "subset-reserve": throw URLError(.timedOut)
            case "subset-lookup", "subset-cancel":
                XCTAssertEqual(body["ids"] as? [String], [ids[1]!,ids[10]!])
                if action == "subset-cancel" { cancelled = true }
                result = ["run":run.uuidString,"started":false,"cancelled":cancelled]
            default: throw AccountConnection.Failure.malformed
            }
            return (try JSONSerialization.data(withJSONObject:result),200)
        })
        let beforeRestart = AccountConnection.CSVSubsetConsent()
        await beforeRestart.prepare(api,draft,rows:rows,full:ids,selected:[1,10],ownerContext:"owner")
        await beforeRestart.apply(api,draft,rows:rows,full:ids,selected:[1,10],ownerContext:"owner",approved:true)
        XCTAssertTrue(beforeRestart.reservationUncertain)
        await beforeRestart.apply(api,draft,rows:rows,full:ids,selected:[1,10],ownerContext:"owner",approved:true)
        beforeRestart.invalidate()
        let expected = try XCTUnwrap(history.sync)
        let report = AccountConnection.SyncHistoryReport()
        await report.load(expected:expected) { history }
        let receipt = try XCTUnwrap(report.receipt)
        let recovery = AccountConnection.SyncReservationRecovery()
        await recovery.lookup(api,receipt:receipt)
        XCTAssertEqual(recovery.state,.unstarted)
        await recovery.cancel(api,receipt:receipt)
        XCTAssertEqual(recovery.state,.cancelled)
        await recovery.cancel(api,receipt:receipt)
        await beforeRestart.start(api,ownerContext:"owner",approved:true)
        let fresh = AccountConnection.CSVSubsetConsent()
        await fresh.prepare(api,draft,rows:rows,full:ids,selected:[1,10],ownerContext:"owner")
        XCTAssertEqual(fresh.items.map(\.position),[1,10])
        XCTAssertEqual(actions,["prepare","subset","subset-reserve","subset-lookup","subset-cancel","prepare","subset"])
    }

    @MainActor
    func testSubsetRecoveryLookupAndExplicitCancel() async throws {
        let run = UUID(), parent = UUID(), source = UUID(), parentSource = UUID()
        let history = try JSONDecoder().decode(AccountProcess.History.self, from:Data("""
        {"incomplete":false,"entries":[],"sync":{"run":"\(run)","parentId":"\(parent)",
         "parentSourceId":"\(parentSource)","sourceId":"\(source)","subset":true,"targetId":"PL_ok","revision":3,
         "rows":[{"position":1,"id":"rightvid001","status":"notSent"}]}}
        """.utf8))
        let receipt = try XCTUnwrap(history.sync)
        var actions:[String] = []
        var mode = "unstarted"
        let api = try AccountConnection(port:4317, transport: { request in
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with:try XCTUnwrap(request.httpBody)) as? [String:Any])
            let action = try XCTUnwrap(body["syncAction"] as? String)
            actions.append(action)
            XCTAssertEqual(body["run"] as? String, run.uuidString.lowercased())
            XCTAssertEqual(body["ids"] as? [String], ["rightvid001"])
            XCTAssertEqual(body["parentSourceId"] as? String, parentSource.uuidString)
            if mode == "timeout" { throw URLError(.timedOut) }
            if mode == "forbidden" { return (Data("{}".utf8), 403) }
            let output:[String:Any] = ["run":mode == "wrong" ? UUID().uuidString : run.uuidString,
                "started":mode == "started", "cancelled":action == "subset-cancel"]
            return (try JSONSerialization.data(withJSONObject:output), 200)
        })
        let model = AccountConnection.SyncReservationRecovery()
        await model.lookup(api, receipt:receipt)
        XCTAssertEqual(model.state, .unstarted)
        mode = "timeout"
        await model.cancel(api, receipt:receipt)
        XCTAssertEqual(model.state, .unknown)
        XCTAssertTrue(model.failed)
        let attempted = actions.count
        await model.cancel(api, receipt:receipt)
        XCTAssertEqual(actions.count, attempted)
        mode = "wrong"
        await model.lookup(api, receipt:receipt)
        XCTAssertEqual(model.state, .unknown)
        XCTAssertTrue(model.failed)
        mode = "forbidden"
        await model.lookup(api, receipt:receipt)
        XCTAssertTrue(model.failed)
        mode = "started"
        await model.lookup(api, receipt:receipt)
        XCTAssertEqual(model.state, .started)
        let started = actions.count
        await model.cancel(api, receipt:receipt)
        XCTAssertEqual(actions.count, started)
        mode = "unstarted"
        await model.lookup(api, receipt:receipt)
        await model.cancel(api, receipt:receipt)
        XCTAssertEqual(model.state, .cancelled)
        let cancelled = actions.count
        await model.cancel(api, receipt:receipt)
        XCTAssertEqual(actions.count, cancelled)
        model.clear()
        XCTAssertEqual(model.state, .unknown)
    }

    @MainActor
    func testSavedSyncReportReloadsExactJobAndClearsStaleContext() async throws {
        let run = UUID(), parent = UUID(), source = UUID()
        func history(_ job: UUID, second: String = "uncertain") throws -> AccountProcess.History {
            try JSONDecoder().decode(AccountProcess.History.self, from: Data("""
            {"incomplete":false,"entries":[],"sync":{"run":"\(job)","parentId":"\(parent)","sourceId":"\(source)",
             "targetId":"PL_ok","revision":3,"rows":[{"position":1,"id":"rightvid001","status":"accepted"},
             {"position":2,"id":"rightvid002","status":"\(second)"},
             {"position":3,"id":"rightvid003","status":"notSent"}]}}
            """.utf8))
        }
        let original = try history(run), expected = try XCTUnwrap(original.sync)
        let screen = AccountConnection.SyncHistoryReport()
        await screen.load(expected:expected) { try history(run) }
        XCTAssertEqual(screen.receipt?.rows.map(\.id), ["rightvid001","rightvid002","rightvid003"])
        XCTAssertEqual(screen.receipt?.rows.map(\.status), [.accepted,.uncertain,.notSent])
        await screen.load(expected:expected) { try history(UUID()) }
        XCTAssertNil(screen.receipt)
        XCTAssertTrue(screen.failed)
        await screen.load(expected:expected) { try history(run, second:"accepted") }
        XCTAssertEqual(screen.receipt?.rows[1].status, .accepted)
        screen.clear()
        XCTAssertNil(screen.receipt)
    }

    @MainActor
    func testSyncHistoryScreenRestoresOnlyMatchingContext() async throws {
        let run = UUID(), parent = UUID()
        let history = try JSONDecoder().decode(AccountProcess.History.self, from: Data("""
        {"incomplete":false,"entries":[],"sync":{"run":"\(run)","parentId":"\(parent)","sourceId":"source",
         "targetId":"PL_ok","revision":3,"rows":[{"position":1,"status":"accepted"},
         {"position":2,"status":"uncertain"},{"position":3,"status":"notSent"}]}}
        """.utf8))
        let context = AccountConnection.SyncHistoryScreen.Context(parent:parent, source:"source", target:"PL_ok",
                                                                  revision:3, account:"owner", generation:1)
        let screen = AccountConnection.SyncHistoryScreen()
        var calls = 0
        await screen.load(context) { calls += 1; return history }
        XCTAssertEqual(screen.rows.map(\.status), [.accepted,.uncertain,.notSent])
        XCTAssertEqual(screen.loadedContext, context)
        let changed = AccountConnection.SyncHistoryScreen.Context(parent:parent, source:"source", target:"other",
                                                                  revision:3, account:"owner", generation:1)
        await screen.load(changed) { calls += 1; return history }
        XCTAssertTrue(screen.rows.isEmpty)
        XCTAssertTrue(screen.failed)
        XCTAssertNil(screen.loadedContext)
        await screen.load(nil) { calls += 1; return history }
        XCTAssertTrue(screen.rows.isEmpty)
        XCTAssertFalse(screen.failed)
        XCTAssertEqual(calls, 2)
        screen.clear()
        XCTAssertTrue(screen.rows.isEmpty)
    }

    @MainActor
    func testSubsetRestoreRequiresExactHistoryContextAndNeverStarts() async throws {
        let run = UUID(), parent = UUID()
        let history = try JSONDecoder().decode(AccountProcess.History.self, from: Data("""
        {"incomplete":false,"entries":[],"sync":{"run":"\(run)","parentId":"\(parent)","sourceId":"source",
         "targetId":"PL_ok","revision":3,"rows":[{"position":1,"status":"accepted"},
         {"position":2,"status":"uncertain"},{"position":3,"status":"notSent"}]}}
        """.utf8))
        var calls = 0
        let api = try AccountConnection(port:4317, transport: { request in
            calls += 1
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String:Any])
            XCTAssertEqual(body["syncAction"] as? String, "status")
            return (Data("""
            {"targetId":"PL_ok","revision":3,"rows":[{"position":1,"status":"accepted"},
             {"position":2,"status":"uncertain"},{"position":3,"status":"notSent"}]}
            """.utf8), 200)
        })
        let model = AccountConnection.CSVSubsetConsent()
        XCTAssertThrowsError(try model.restore(history, run:UUID(), parent:parent, source:"source", target:"PL_ok", revision:3, ownerContext:"profile-owner"))
        XCTAssertThrowsError(try model.restore(history, run:run, parent:parent, source:"other", target:"PL_ok", revision:3, ownerContext:"profile-owner"))
        XCTAssertThrowsError(try model.restore(history, run:run, parent:parent, source:"source", target:"PL_ok", revision:4, ownerContext:"profile-owner"))
        try model.restore(history, run:run, parent:parent, source:"source", target:"PL_ok", revision:3, ownerContext:"profile-owner")
        XCTAssertEqual(model.outcomes[1], .accepted)
        XCTAssertEqual(model.outcomes[2], .uncertain)
        XCTAssertEqual(model.outcomes[3], .notSent)
        await model.start(api, ownerContext:"profile-owner", approved:true)
        await model.refreshStatus(api, ownerContext:"wrong")
        XCTAssertEqual(calls, 0)
        await model.refreshStatus(api, ownerContext:"profile-owner")
        XCTAssertEqual(calls, 1)
        XCTAssertEqual(model.outcomes[2], .uncertain)
    }

    @MainActor
    func testSubsetReservationConsumesConsentAndRejectsMismatch() async throws {
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from: Data("""
        {"id":"\(UUID())","source":"csv","sourceId":"old","dest":"youtube","targetId":"PL_ok",
         "importPartial":false,"status":"ready","processed":12,"revision":3}
        """.utf8))
        let rows = (1...12).map { position in AccountProcess.CSVRow(importId:"fresh", partial:false,
            row:position+1, position:position, title:"Fixture", artist:"", ids:[:], unavailable:false) }
        let ids = Dictionary(uniqueKeysWithValues: (1...12).map { ($0, String(format:"rightvid%03d", $0)) })
        let all = (1...12).map { ["position":$0,"id":ids[$0]!] as [String:Any] }
        let states = (1...12).map { ["position":$0,"reason":"missing"] as [String:Any] }
        let deadline = Date().addingTimeInterval(60).timeIntervalSince1970 * 1000
        let run = UUID(), next = UUID()
        var actions: [String] = []
        var mode = "success"
        let api = try AccountConnection(port:4317, transport: { request in
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String:Any])
            let action = try XCTUnwrap(body["syncAction"] as? String)
            actions.append(action)
            let result: [String:Any]
            switch action {
            case "prepare": result = ["readOnly":true,"sourceId":"fresh","targetId":"PL_ok","total":12,"revision":3,
                "confirmation":"first","expires":deadline,"missing":all,"rows":states]
            case "subset": result = ["readOnly":true,"confirmation":"second","expires":deadline-1,"missing":[all[0],all[9]]]
            case "subset-reserve":
                XCTAssertEqual(body["confirmation"] as? String, "second")
                XCTAssertEqual(body["confirmed"] as? Bool, true)
                if mode == "timeout" { throw URLError(.timedOut) }
                result = ["readOnly":true,"reserved":true,"run":run.uuidString,"confirmation":next.uuidString,
                          "expires":deadline-1,"missing":mode == "mismatch" ? [all[1]] : [all[0],all[9]]]
            case "start":
                XCTAssertEqual(body["run"] as? String, run.uuidString.lowercased())
                XCTAssertEqual(body["confirmation"] as? String, next.uuidString)
                XCTAssertEqual(body["confirmed"] as? Bool, true)
                throw URLError(.timedOut)
            case "stop":
                XCTAssertEqual(body["run"] as? String, run.uuidString.lowercased())
                result = ["run":run.uuidString.lowercased(),"stopRequested":true]
            case "status":
                XCTAssertEqual(body["run"] as? String, run.uuidString.lowercased())
                XCTAssertNil(body["confirmation"])
                result = ["targetId":"PL_ok", "revision":3, "run":run.uuidString.lowercased(), "running":true,
                          "rows":[["position":1,"status":"accepted"],["position":10,"status":"uncertain"]]]
            default: throw AccountConnection.Failure.malformed
            }
            return (try JSONSerialization.data(withJSONObject:result), 200)
        })
        for scenario in ["success", "timeout", "mismatch"] {
            mode = scenario
            let model = AccountConnection.CSVSubsetConsent()
            await model.prepare(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile")
            await model.reserve(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"wrong")
            XCTAssertFalse(model.reservationAttempted)
            await model.prepare(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile")
            await model.reserve(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile")
            let count = actions.count
            await model.reserve(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile")
            XCTAssertEqual(actions.count, count)
            XCTAssertTrue(model.reservationAttempted)
            if scenario == "success" {
                XCTAssertEqual(model.reservationRun, run)
                XCTAssertFalse(model.reservationUncertain)
                let beforeStart = actions.count
                await model.start(api, ownerContext:"wrong", approved:true)
                await model.start(api, ownerContext:"owner-profile", approved:false)
                XCTAssertEqual(actions.count, beforeStart)
                await model.start(api, ownerContext:"owner-profile", approved:true)
                XCTAssertTrue(model.startUncertain)
                XCTAssertEqual(model.issue, .offline)
                await model.start(api, ownerContext:"owner-profile", approved:true)
                XCTAssertEqual(actions.filter { $0 == "start" }.count, 1)
                await model.refreshStatus(api, ownerContext:"wrong")
                XCTAssertTrue(model.outcomes.isEmpty)
                await model.refreshStatus(api, ownerContext:"owner-profile")
                XCTAssertFalse(model.startUncertain)
                XCTAssertEqual(model.outcomes[1], .accepted)
                XCTAssertEqual(model.outcomes[10], .uncertain)
                XCTAssertEqual(actions.last, "status")
                await model.stop(api, ownerContext:"wrong")
                XCTAssertEqual(actions.last, "status")
                await model.stop(api, ownerContext:"owner-profile")
                await model.stop(api, ownerContext:"owner-profile")
                XCTAssertTrue(model.stopRequested)
                XCTAssertEqual(actions.filter { $0 == "stop" }.count, 1)
            } else {
                XCTAssertNil(model.reservationRun)
                XCTAssertTrue(model.reservationUncertain)
                XCTAssertEqual(model.issue, scenario == "timeout" ? .offline : .malformed)
            }
            model.invalidate()
            XCTAssertNil(model.reservationRun)
            XCTAssertTrue(model.reservationAttempted)
        }
        mode = "success"
        actions.removeAll()
        let flow = AccountConnection.CSVSubsetConsent()
        await flow.prepare(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile")
        await flow.apply(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile", approved:false)
        XCTAssertEqual(actions, ["prepare","subset"])
        await flow.apply(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"wrong", approved:true)
        XCTAssertEqual(actions, ["prepare","subset"])
        await flow.prepare(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile")
        await flow.apply(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile", approved:true)
        await flow.apply(api, draft, rows:rows, full:ids, selected:[1,10], ownerContext:"owner-profile", approved:true)
        XCTAssertTrue(flow.startUncertain)
        await flow.refreshStatus(api, ownerContext:"owner-profile")
        await flow.stop(api, ownerContext:"owner-profile")
        XCTAssertTrue(flow.stopRequested)
        XCTAssertEqual(actions, ["prepare","subset","prepare","subset","subset-reserve","start","status","stop"])
    }

    @MainActor
    func testSubsetConsentReadOnlyAndMismatch() async throws {
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from: Data("""
        {"id":"\(UUID())","source":"csv","sourceId":"old","dest":"youtube","targetId":"PL_ok",
         "importPartial":false,"status":"ready","processed":12,"revision":3}
        """.utf8))
        let rows = (1...12).map { position in AccountProcess.CSVRow(importId:"fresh", partial:false,
            row:position+1, position:position, title:"Fixture", artist:"", ids:[:], unavailable:false) }
        let ids = Dictionary(uniqueKeysWithValues: (1...12).map { ($0, String(format:"rightvid%03d", $0)) })
        let all = (1...12).map { ["position":$0,"id":ids[$0]!] as [String:Any] }
        let states = (1...12).map { ["position":$0,"reason":"missing"] as [String:Any] }
        var actions: [String] = []
        var mismatch = false
        var expired = false
        let validDeadline = Date().addingTimeInterval(60).timeIntervalSince1970 * 1000
        let api = try AccountConnection(port:4317, transport: { request in
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String:Any])
            let action = try XCTUnwrap(body["syncAction"] as? String)
            actions.append(action)
            let deadline = expired ? 1.0 : validDeadline
            let data: [String:Any]
            switch action {
            case "prepare":
                data = ["readOnly":true,"sourceId":"fresh","targetId":"PL_ok","total":12,"revision":3,
                        "confirmation":"first","expires":deadline,"missing":all,"rows":states]
            case "subset":
                XCTAssertEqual(body["ids"] as? [String], [ids[1]!,ids[10]!])
                data = ["readOnly":true,"confirmation":"second","expires":deadline - 1,
                        "missing": mismatch ? [all[1]] : [all[0],all[9]]]
            case "subset-confirm":
                XCTAssertEqual(body["confirmation"] as? String, "second")
                XCTAssertEqual(body["confirmed"] as? Bool, true)
                data = ["readOnly":true,"checked":true,"missing":[all[0],all[9]]]
            default: throw AccountConnection.Failure.malformed
            }
            return (try JSONSerialization.data(withJSONObject:data), 200)
        })
        let model = AccountConnection.CSVSubsetConsent()
        await model.prepare(api, draft, rows:rows, full:ids, selected:[1,10])
        XCTAssertEqual(model.items.map(\.position), [1,10])
        await model.confirm(api)
        await model.confirm(api)
        XCTAssertTrue(model.confirmed)
        XCTAssertEqual(actions, ["prepare","subset","subset-confirm"])
        model.invalidate()
        XCTAssertTrue(model.items.isEmpty)
        mismatch = true
        await model.prepare(api, draft, rows:rows, full:ids, selected:[1,10])
        XCTAssertEqual(model.issue, .malformed)
        await model.confirm(api)
        XCTAssertEqual(actions, ["prepare","subset","subset-confirm","prepare","subset"])
        mismatch = false
        expired = true
        await model.prepare(api, draft, rows:rows, full:ids, selected:[1,10])
        XCTAssertEqual(model.issue, .busy)
        XCTAssertEqual(actions.last, "prepare")
        expired = false
        var stale = ids
        stale[1] = "rightvid999"
        await model.prepare(api, draft, rows:rows, full:stale, selected:[1,10])
        XCTAssertEqual(model.issue, .busy)
        XCTAssertEqual(actions.last, "prepare")
    }

    @MainActor
    func testSubsetSelectionLimitOrderAndContextReset() {
        let ids = Dictionary(uniqueKeysWithValues: (1...12).map { ($0, "track-\($0)") })
        var selection = AccountConnection.SyncSubsetSelection()
        selection.update(ids: ids, context: "source|target|account|revision")
        for position in (1...10).reversed() { selection.set(position, selected: true) }
        selection.set(11, selected: true)
        selection.set(99, selected: true)
        XCTAssertEqual(selection.ordered, Array(1...10))
        selection.set(4, selected: false)
        selection.set(11, selected: true)
        XCTAssertEqual(selection.ordered, [1,2,3,5,6,7,8,9,10,11])
        selection.update(ids: ids, context: "source|target|account|revision")
        XCTAssertEqual(selection.selected.count, 10)
        selection.update(ids: ids, context: "source|target|other-account|revision")
        XCTAssertTrue(selection.selected.isEmpty)
        selection.set(1, selected: true)
        var changed = ids
        changed[1] = "another-id"
        selection.update(ids: changed, context: "source|target|other-account|revision")
        XCTAssertTrue(selection.selected.isEmpty)
        for context in ["other-source", "other-target", "other-revision"] {
            selection.set(1, selected: true)
            selection.update(ids: changed, context: context)
            XCTAssertTrue(selection.selected.isEmpty)
        }
    }

    @MainActor
    func testSyncProgressSummaryUsesLastCheckedPlanAndScopedHistory() throws {
        let all = Dictionary(uniqueKeysWithValues: (1...12).map { ($0, "id\($0)") })
        let initial = AccountConnection.SyncProgressSummary(ids: all, rows: [], contextVerified: true, active: false)
        XCTAssertEqual(initial.remaining, 12)
        XCTAssertEqual(initial.next, 10)
        XCTAssertEqual(initial.minimumConfirmations, 2)
        let large = Dictionary(uniqueKeysWithValues: (1...632).map { ($0, "id\($0)") })
        let largePlan = AccountConnection.SyncProgressSummary(ids: large, rows: [], contextVerified: true, active: false)
        XCTAssertEqual(largePlan.minimumConfirmations, 64)
        let json = (1...10).map { ["position": $0, "id": "id\($0)", "status": "accepted"] as [String:Any] }
        let accepted = try JSONDecoder().decode([AccountConnection.CSVSync.Receipt.Row].self,
            from: JSONSerialization.data(withJSONObject: json))
        let stale = AccountConnection.SyncProgressSummary(ids: all, rows: accepted, contextVerified: true, active: false)
        XCTAssertTrue(stale.needsRefresh)
        XCTAssertNil(stale.next)
        XCTAssertNil(stale.minimumConfirmations)
        let remaining = all.filter { $0.key > 10 }
        let fresh = AccountConnection.SyncProgressSummary(ids: remaining, rows: accepted, contextVerified: true, active: false)
        XCTAssertEqual(fresh.remaining, 2)
        XCTAssertEqual(fresh.accepted, 10)
        XCTAssertEqual(fresh.next, 2)
        XCTAssertEqual(fresh.minimumConfirmations, 1)
        var ambiguous = json
        ambiguous[9]["status"] = "uncertain"
        let uncertainRows = try JSONDecoder().decode([AccountConnection.CSVSync.Receipt.Row].self,
            from: JSONSerialization.data(withJSONObject: ambiguous))
        let uncertain = AccountConnection.SyncProgressSummary(ids: remaining, rows: uncertainRows, contextVerified: true, active: false)
        XCTAssertEqual(uncertain.accepted, 9)
        XCTAssertEqual(uncertain.uncertain, 1)
        XCTAssertTrue(uncertain.needsRefresh)
        XCTAssertNil(uncertain.next)
        XCTAssertNil(uncertain.minimumConfirmations)
        let changedAccount = AccountConnection.SyncProgressSummary(ids: remaining, rows: [], contextVerified: false, active: false)
        XCTAssertTrue(changedAccount.needsRefresh)
        XCTAssertNil(changedAccount.next)
        XCTAssertNil(changedAccount.minimumConfirmations)
        let completed = AccountConnection.SyncProgressSummary(ids: [:], rows: accepted, contextVerified: true, active: false)
        XCTAssertEqual(completed.remaining, 0)
        XCTAssertEqual(completed.next, 0)
        XCTAssertEqual(completed.minimumConfirmations, 0)
    }

    @MainActor
    func testSelectNextRequiresFreshPlanAndConfirmedHistory() throws {
        let parent = UUID(), source = UUID().uuidString, parentSource = UUID().uuidString
        let all = Dictionary(uniqueKeysWithValues:(1...12).map { ($0, String(format:"rightvid%03d", $0)) })
        let empty = try JSONDecoder().decode(AccountProcess.History.self, from:Data(#"{"entries":[],"incomplete":false}"#.utf8))
        func history(_ statuses: [String], incomplete: Bool = false) throws -> AccountProcess.History {
            let rows = statuses.enumerated().map { ["position":$0.offset + 1, "id":all[$0.offset + 1]!, "status":$0.element] as [String:Any] }
            let sync: [String:Any] = ["targetId":"PL_ok", "revision":4, "parentId":parent.uuidString,
                "parentSourceId":parentSource, "sourceId":source, "rows":rows]
            return try JSONDecoder().decode(AccountProcess.History.self,
                from:JSONSerialization.data(withJSONObject:["entries":[], "incomplete":incomplete, "sync":sync]))
        }
        var selection = AccountConnection.SyncSubsetSelection()
        selection.update(ids:all, context:"account-1")
        XCTAssertTrue(selection.selectNext(verified:all, context:"account-1", history:empty,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:4))
        XCTAssertEqual(selection.ordered, Array(1...10))
        selection.set(3, selected:false)
        XCTAssertEqual(selection.ordered, [1,2,4,5,6,7,8,9,10])
        let remaining = all.filter { $0.key > 10 }
        selection.update(ids:remaining, context:"account-1")
        let accepted = try history(Array(repeating:"accepted", count:10))
        XCTAssertTrue(selection.selectNext(verified:remaining, context:"account-1", history:accepted,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:4))
        XCTAssertEqual(selection.ordered, [11,12])
        let uncertain = try history(Array(repeating:"accepted", count:9) + ["uncertain"])
        XCTAssertFalse(selection.selectNext(verified:remaining, context:"account-1", history:uncertain,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:4))
        let incomplete = try history(Array(repeating:"accepted", count:10), incomplete:true)
        XCTAssertFalse(selection.selectNext(verified:remaining, context:"account-1", history:incomplete,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:4))
        XCTAssertFalse(selection.selectNext(verified:remaining, context:"account-1", history:accepted,
            parent:parent, source:source, parentSource:parentSource, target:"PL_other", revision:4))
        XCTAssertFalse(selection.selectNext(verified:remaining, context:"account-1", history:accepted,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:5))
        XCTAssertFalse(selection.selectNext(verified:all, context:"account-1", history:accepted,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:4))
        selection.update(ids:remaining, context:"other-account")
        XCTAssertTrue(selection.ordered.isEmpty)
        XCTAssertFalse(selection.selectNext(verified:remaining, context:"account-1", history:accepted,
            parent:parent, source:source, parentSource:parentSource, target:"PL_ok", revision:4))
    }

    @MainActor
    func testCSVSyncSingleSubmitAndReadback() async throws {
        XCTAssertEqual(AccountConnection.CSVSync.limit, 10)
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from: Data("""
        {"id":"\(UUID())","source":"csv","sourceId":"old","dest":"youtube","targetId":"PL_ok",
         "importPartial":false,"status":"ready","processed":1,"revision":3}
        """.utf8))
        let rows = [AccountProcess.CSVRow(importId: "fresh", partial: false, row: 2,
            position: 1, title: "Fixture", artist: "", ids: [:], unavailable: false)]
        let ids = [1: "rightvid033"]
        var actions: [String] = []
        var timeout = true
        var expires = Date().addingTimeInterval(120).timeIntervalSince1970 * 1000
        let run = UUID().uuidString
        let api = try AccountConnection(port: 4317, transport: { request in
            let data = try XCTUnwrap(request.httpBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            let action = try XCTUnwrap(body["syncAction"] as? String)
            actions.append(action)
            if action != "prepare" {
                XCTAssertEqual(body["compact"] as? Bool, true)
                XCTAssertNil(body["missing"])
            }
            XCTAssertEqual(body["targetId"] as? String, "PL_ok")
            XCTAssertEqual(body["revision"] as? Int, 3)
            switch action {
            case "prepare":
                return (Data("""
                {"readOnly":true,"sourceId":"fresh","targetId":"PL_ok","total":1,"revision":3,
                 "confirmation":"first","expires":\(expires),"missing":[{"position":1,"id":"rightvid033"}],
                 "rows":[{"position":1,"reason":"missing"}]}
                """.utf8), 200)
            case "reserve":
                XCTAssertEqual(body["confirmation"] as? String, "first")
                return (Data("""
                {"reserved":true,"run":"\(run)","confirmation":"second","expires":\(expires)}
                """.utf8), 200)
            case "start":
                XCTAssertEqual(body["confirmation"] as? String, "second")
                XCTAssertEqual(body["confirmed"] as? Bool, true)
                if timeout { throw URLError(.timedOut) }
                return (Data(#"{"run":"\#(run)","running":true}"#.utf8), 200)
            case "stop":
                XCTAssertEqual(body["run"] as? String, run)
                XCTAssertNil(body["confirmation"])
                return (Data(#"{"run":"\#(run)","stopRequested":true}"#.utf8), 200)
            default:
                XCTAssertEqual(action, "status")
                XCTAssertEqual(body["run"] as? String, run)
                XCTAssertNil(body["confirmation"])
                XCTAssertNil(body["confirmed"])
                if !timeout {
                    let active = !actions.contains("stop")
                    return (Data(#"{"run":"\#(run)","running":\#(active),"stopRequested":\#(!active),"targetId":"PL_ok","revision":3,"rows":[{"position":1,"status":"notSent"}]}"#.utf8), 200)
                }
                return (Data(#"{"targetId":"PL_ok","revision":3,"rows":[{"position":1,"status":"uncertain"}]}"#.utf8), 200)
            }
        })
        let sync = AccountConnection.CSVSync()
        await sync.prepare(api, draft, rows, ids: ids)
        await sync.confirm(api)
        XCTAssertEqual(sync.issue, .offline)
        await sync.confirm(api)
        await sync.refresh(api)
        XCTAssertEqual(sync.outcomes[1], .uncertain)
        XCTAssertEqual(actions, ["prepare", "reserve", "start", "status"])
        expires = 1
        let expired = AccountConnection.CSVSync()
        await expired.prepare(api, draft, rows, ids: ids)
        await expired.confirm(api)
        XCTAssertEqual(expired.issue, .busy)
        XCTAssertEqual(actions.count, 5)

        expires = Date().addingTimeInterval(120).timeIntervalSince1970 * 1000
        timeout = false
        actions.removeAll()
        let live = AccountConnection.CSVSync()
        await live.prepare(api, draft, rows, ids: ids)
        await live.confirm(api)
        await live.confirm(api)
        await live.refresh(api)
        XCTAssertTrue(live.running)
        await live.stop(api)
        await live.stop(api)
        XCTAssertTrue(live.stopping)
        await live.refresh(api)
        XCTAssertFalse(live.running)
        XCTAssertEqual(live.outcomes[1], .notSent)
        XCTAssertEqual(actions, ["prepare", "reserve", "start", "status", "stop", "status"])
    }

    @MainActor
    func testCSVDeltaReadOnlyStates() async throws {
        let id = UUID().uuidString.lowercased()
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from: Data("""
        {"id":"\(id)","source":"csv","sourceId":"old","dest":"youtube","targetId":"PL_ok",
         "importPartial":false,"status":"ready","processed":5,"revision":3}
        """.utf8))
        let rows = (1...5).map { AccountProcess.CSVRow(importId: "fresh", partial: false, row: $0 + 1,
            position: $0, title: "Fixture", artist: "", ids: [:], unavailable: false) }
        var calls = 0
        var code = 200
        var target = "PL_ok"
        var empty = false
        let api = try AccountConnection(port: 4317, transport: { request in
            calls += 1
            XCTAssertEqual(request.url?.path, "/api/preview/\(id)/delta")
            XCTAssertEqual(request.httpMethod, "POST")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            XCTAssertEqual(body["sourceId"] as? String, "fresh")
            XCTAssertEqual(body["targetId"] as? String, "PL_ok")
            XCTAssertEqual(body["revision"] as? Int, 3)
            if code != 200 { return (Data(#"{"error":"Rate limited","retryAfter":60}"#.utf8), code) }
            if body["missingOnly"] as? Bool == true {
                let reasons = [empty ? "existing" : "missing", "existing", "unknown", "repeated", "skipped"]
                let states = reasons.enumerated().map { ["position": $0.offset + 1, "reason": $0.element] as [String: Any] }
                let missing: [[String: Any]] = empty ? [] : [["position": 1, "id": "rightvid033"]]
                return (try JSONSerialization.data(withJSONObject: [
                    "readOnly": true, "total": 5, "targetId": target, "revision": 3, "sourceId": "fresh",
                    "rows": states, "missing": missing
                ]), 200)
            }
            return (Data(#"{"readOnly":true,"total":5,"states":["new","existing","unknown","repeated","skipped"]}"#.utf8), 200)
        })
        let plan = try await api.delta(draft, rows: rows)
        XCTAssertEqual(plan.states, [.new, .existing, .unknown, .repeated, .skipped])
        let file = ReportFile(plan.report(target: draft.targetId, rows: rows))
        let json = try JSONEncoder().encode(file.report)
        let report = try XCTUnwrap(JSONSerialization.jsonObject(with: json) as? [String: Any])
        XCTAssertEqual(Set(report.keys), ["source", "destination", "targetId", "readOnly", "rows"])
        XCTAssertEqual(report["source"] as? String, "csv")
        XCTAssertEqual(report["destination"] as? String, "youtube")
        XCTAssertEqual(report["targetId"] as? String, "PL_ok")
        XCTAssertEqual(report["readOnly"] as? Bool, true)
        let items = try XCTUnwrap(report["rows"] as? [[String: Any]])
        XCTAssertEqual(items.compactMap { $0["position"] as? Int }, [1, 2, 3, 4, 5])
        XCTAssertEqual(items.compactMap { $0["status"] as? String }, ["new", "existing", "unknown", "repeated", "skipped"])
        XCTAssertFalse(String(decoding: json, as: UTF8.self).contains("fresh"))
        XCTAssertTrue(plan.summary(true).contains("Повторы 1"))
        XCTAssertTrue(plan.summary(false).contains("Unknown 1"))
        for (status, error) in [(409, AccountConnection.Failure.busy), (429, AccountConnection.Failure.retryAfter(60))] {
            code = status
            do { _ = try await api.delta(draft, rows: rows); XCTFail() }
            catch let failure as AccountConnection.Failure { XCTAssertEqual(failure, error) }
        }
        do { _ = try await api.delta(draft, rows: Array(rows.dropFirst())); XCTFail() }
        catch AccountConnection.Failure.malformed {}
        XCTAssertEqual(calls, 3)
        code = 200
        let confirmed = try await api.missingPlan(draft, rows: rows)
        XCTAssertEqual(confirmed, [1: "rightvid033"])
        empty = true
        let none = try await api.missingPlan(draft, rows: rows)
        XCTAssertTrue(none.isEmpty)
        target = "PL_other"
        do { _ = try await api.missingPlan(draft, rows: rows); XCTFail() }
        catch AccountConnection.Failure.malformed {}
        for (status, error) in [(409, AccountConnection.Failure.busy), (403, AccountConnection.Failure.forbidden), (429, AccountConnection.Failure.retryAfter(60))] {
            code = status
            do { _ = try await api.missingPlan(draft, rows: rows); XCTFail() }
            catch let failure as AccountConnection.Failure { XCTAssertEqual(failure, error) }
        }
        XCTAssertEqual(calls, 9)
    }

    @MainActor
    func testTransferHelpOpensOnlyDestinationSupport() {
        for ru in [true, false] {
            XCTAssertEqual(TransferHelp(reverse: true, ru: ru).helpURL.absoluteString,
                           "https://support.spotify.com/article/importing-your-playlists-to-spotify/")
            XCTAssertEqual(TransferHelp(reverse: false, ru: ru).helpURL.absoluteString,
                           "https://support.google.com/youtubemusic/answer/14729358")
        }
    }

    @MainActor
    func testYouTubeSetupAndInsertEstimate() {
        for ru in [true, false] {
            for (count, units) in [(0, 0), (200, 10000), (632, 31600)] {
                let text = YouTubeGuide.estimate(unique: count, ru: ru)
                XCTAssertTrue(text.contains(String(units)))
                XCTAssertTrue(text.contains(ru ? "до " : "up to "))
                XCTAssertTrue(text.contains(ru ? "уже имеющиеся" : "existing tracks"))
            }
            let estimate = YouTubeGuide.estimate(unique: 632, ru: ru)
            XCTAssertTrue(estimate.contains("31600"))
            XCTAssertTrue(estimate.contains(ru ? "неизвестен" : "unknown"))
            let issues = ["permission", "quota", "rate", "declined", "incomplete"]
            XCTAssertEqual(Set(issues.compactMap { YouTubeGuide.issue($0, ru: ru) }).count, issues.count)
            XCTAssertNil(YouTubeGuide.issue(nil, ru: ru))
        }
    }

    @MainActor
    func testContinuationSheetAndSingleUseConfirmation() async throws {
        let id = UUID().uuidString.lowercased(), nonce = UUID().uuidString.lowercased()
        let target = "PL_fixture"
        let data = Data("""
        {"id":"\(id)","targetId":"\(target)","selected":2,"missing":["A","B"],"unverified":["A"],
         "saved":{"status":"unverified","already":0,"skipped":0,"duplicate":0,"notSent":1,"unverified":1,
         "rows":[{"position":1,"candidateId":"A","outcome":"unverified"},{"position":2,"candidateId":"B","outcome":"notSent"}]}}
        """.utf8)
        let report = try JSONDecoder().decode(AccountConnection.Verification.self, from: data)
        var commands: [String] = []
        var mode = "timeout"
        let api = try AccountConnection(port: 4317, transport: { req in
            XCTAssertEqual(req.url?.path, "/api/preview/\(id)/verify")
            return (data, 200)
        }, ownerPipe: { action, payload in
            commands.append(action.rawValue)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: Any])
            XCTAssertEqual(body["id"] as? String, id)
            XCTAssertEqual(body["targetId"] as? String, target)
            if action == .prepare {
                if mode == "limit" { return (Data(#"{"retryAfter":60}"#.utf8), 429) }
                let dest = mode == "wrong" ? "PL_other" : target
                return (Data("""
                {"id":"\(id)","targetId":"\(dest)","confirmation":"\(nonce)","revision":4,"ids":["B"]}
                """.utf8), 200)
            }
            XCTAssertEqual(body["confirmation"] as? String, nonce)
            XCTAssertEqual(body["revision"] as? Int, 4)
            XCTAssertEqual(body["confirmed"] as? Bool, action == .confirm ? true : nil)
            if action == .confirm && mode == "timeout" { throw URLError(.timedOut) }
            if mode == "expired" { return (Data("{}".utf8), 409) }
            let state = action == .stop ? "stopping" : action == .status ? "stopped" : "running"
            return (Data("{\"id\":\"\(id)\",\"state\":\"\(state)\"}".utf8), action == .status ? 200 : 202)
        })
        for scenario in ["timeout", "cancel", "limit", "wrong", "expired", "clock"] {
            commands = []
            mode = scenario
            let model = AccountContinuation()
            await model.send(.prepare, api: api, report: report)
            if scenario == "clock" { model.tick(.now + .seconds(121)) }
            await model.send(.confirm, api: api, report: report)
            await model.send(.confirm, api: api, report: report)
            switch scenario {
            case "clock": XCTAssertEqual(model.stage, .expired)
            case "limit": XCTAssertEqual(model.failure, .retryAfter(60))
            case "wrong": XCTAssertEqual(model.failure, .busy)
            case "expired": XCTAssertEqual(model.failure, .busy)
            case "timeout":
                XCTAssertEqual(model.stage, .unknown)
                await model.send(.status, api: api, report: report)
                XCTAssertEqual(commands, ["prepare", "confirm", "status"])
            default:
                await model.send(.stop, api: api, report: report)
                await model.send(.status, api: api, report: report)
                XCTAssertEqual(model.stage, .stopped)
                XCTAssertEqual(commands, ["prepare", "confirm", "stop", "status"])
            }
            XCTAssertEqual(commands.filter { $0 == "confirm" }.count,
                           ["wrong", "limit", "clock"].contains(scenario) ? 0 : 1)
        }
        _ = NSApplication.shared
        for ru in [true, false] {
            let host = NSHostingView(rootView: ContinuationSheet(api: api, report: report, ru: ru)
                .preferredColorScheme(ru ? .light : .dark))
            XCTAssertEqual(host.fittingSize.width, 480, accuracy: 1)
        }
    }

    func testChromeSnapshotPositions() throws {
        let data = Data("""
        {"linked":"fixture","playlist":{"id":"P","name":"List","total":8,"partial":true,"tracks":[
          {"position":4,"id":"A","title":"One","artist":"X","duration":123000,"unavailable":false},
          {"position":5,"id":null,"title":"Two","artist":"","duration":0,"unavailable":true},
          {"position":6,"id":"A","title":"One","artist":"X","duration":123000,"unavailable":false}]}}
        """.utf8)
        let list = try XCTUnwrap(JSONDecoder().decode(AccountProcess.ChromeLink.self, from: data).playlist)
        XCTAssertTrue(list.partial)
        XCTAssertEqual(list.tracks.map(\.position), [4, 5, 6])
        XCTAssertEqual(list.tracks[0].id, list.tracks[2].id)
        XCTAssertTrue(list.tracks[1].unavailable)
    }

    @MainActor
    func testStatusAndExplicitBrowserAction() async throws {
        let status = #"{"configured":{"spotify":false,"youtube":true},"accounts":{"spotify":null,"youtube":{"name":"Fixture"}},"youtubeApiConnected":true,"spotifyBrowserOnline":false}"#
        var opened: [URL] = []
        let client = try AccountConnection(port: 4317, transport: { req in
            XCTAssertFalse(req.httpShouldHandleCookies)
            if req.httpMethod == "GET" {
                XCTAssertEqual(req.url?.absoluteString, "http://127.0.0.1:4317/api/status")
                return (Data(status.utf8), 200)
            }
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.url?.absoluteString, "http://127.0.0.1:4317/api/connect/youtube")
            XCTAssertEqual(req.httpBody, Data("{}".utf8))
            let link = "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=test&state=test&code_challenge=test&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A4317%2Fauth%2Fyoutube%2Fcallback"
            return (try JSONEncoder().encode(["url": link]), 200)
        }, open: { opened.append($0); return true })
        let snapshot = try await client.status()
        XCTAssertNil(snapshot.accounts.spotify)
        XCTAssertFalse(snapshot.configured.spotify)
        XCTAssertEqual(snapshot.accounts.youtube?.name, "Fixture")
        XCTAssertTrue(opened.isEmpty)
        try await client.beginAuthorization(.youtube)
        XCTAssertEqual(opened.map(\.host), ["accounts.google.com"])
    }

    @MainActor
    func testRejectedDestinationsAndErrorsNeverOpenBrowser() async throws {
        let link = "https://accounts.spotify.com/authorize?response_type=code&client_id=test&state=test&code_challenge=test&code_challenge_method=S256&redirect_uri=http://127.0.0.1:4317/auth/spotify/callback"
        let cases: [(String, Int, AccountConnection.Failure)] = [
            (link.replacingOccurrences(of: "4317", with: "4318"), 200, .unsafeDestination),
            (link.replacingOccurrences(of: ".com/", with: ".com.invalid/"), 200, .unsafeDestination),
            (link + "&redirect_uri=other", 200, .unsafeDestination),
            (link, 403, .forbidden), (link, 409, .busy), (link, 400, .http(400)),
            (link, 302, .http(302)), (link, 0, .offline)
        ]
        for (url, code, expected) in cases {
            let client = try AccountConnection(port: 4317, transport: { _ in
                if code == 0 { throw URLError(.cannotConnectToHost) }
                return (try JSONEncoder().encode(["url": url]), code)
            }, open: { _ in XCTFail(); return false })
            do { try await client.beginAuthorization(.spotify); XCTFail() }
            catch { XCTAssertEqual(error as? AccountConnection.Failure, expected) }
        }
    }
}

#if DEBUG
extension AccountConnectionTests {
    @MainActor
    func testDisconnectRequiresReceiptAndRejectsRedirect() async throws {
        for code in [200, 302] {
            let api = try AccountConnection(port: 4317, transport: { request in
                XCTAssertEqual(request.url?.absoluteString, "http://127.0.0.1:4317/api/disconnect/spotify")
                XCTAssertEqual(request.httpMethod, "POST")
                return (Data(#"{"ok":false}"#.utf8), code)
            }, open: { _ in XCTFail(); return false })
            do { try await api.disconnect(.spotify); XCTFail() }
            catch { XCTAssertEqual(error as? AccountConnection.Failure, code == 200 ? .malformed : .http(302)) }
        }
    }

    @MainActor
    func testChromeIDValidation() {
        let id = "abcdefghijklmnopabcdefghijklmnop"
        for value in [id, id + "\n", id + "\r\n", "  " + id + " \t"] {
            XCTAssertEqual(value.range(of: #"^[a-p]{32}\z"#, options: .regularExpression) != nil, value == id)
            XCTAssertEqual(AccountProcess.chromeID(value), id)
        }
        for value in ["", String(id.dropLast()), id + "a", id.uppercased(), "q" + String(id.dropFirst()),
                      "a b" + String(id.dropFirst(2)), "a\nb" + String(id.dropFirst(2)), "а" + String(id.dropFirst())] {
            XCTAssertNil(AccountProcess.chromeID(String(value)))
        }
    }

    @MainActor
    func testPreviewStartWindowWithoutEngine() async throws {
        _ = NSApplication.shared
        let bounds = NSRect(x: 0, y: 0, width: 900, height: 620)
        for (language, appearance) in [("ru", NSAppearance.Name.aqua), ("en", NSAppearance.Name.darkAqua)] {
            let host = NSHostingView(rootView: AccountScreen().environment(\.locale, Locale(identifier: language)))
            let window = NSWindow(contentRect: bounds, styleMask: [.titled, .resizable], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: appearance)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            defer { window.orderOut(nil) }
            await Task.yield()
            host.layoutSubtreeIfNeeded()
            XCTAssertLessThanOrEqual(host.fittingSize.width, bounds.width)
            let image = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: image)
            XCTAssertGreaterThanOrEqual(image.pixelsWide, Int(bounds.width))
            XCTAssertFalse(host.hasAmbiguousLayout)
        }
    }

    @MainActor
    func testChromeIDFieldPaste() async throws {
        _ = NSApplication.shared
        var value = ""
        var starts = 0
        let entry = ChromeIDEntry(ru: true, value: Binding(get: { value }, set: { value = $0 })) { _ in starts += 1 }
        let host = NSHostingView(rootView: VStack { entry }.frame(width: 470, height: 180))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 470, height: 180),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        await Task.yield()
        host.layoutSubtreeIfNeeded()
        func find(_ view: NSView) -> NSTextField? {
            if let field = view as? NSTextField, field.isEditable { return field }
            return view.subviews.lazy.compactMap { find($0) }.first
        }
        let field = try XCTUnwrap(find(host))
        XCTAssertTrue(window.makeFirstResponder(field))
        let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let id = "abcdefghijklmnopabcdefghijklmnop"
        board.setString(id + "\r\n", forType: .string)
        entry.paste(from: board)
        XCTAssertEqual(value, id)
        board.clearContents()
        board.setString("invalid", forType: .string)
        entry.paste(from: board)
        XCTAssertEqual(value, "")
        XCTAssertEqual(starts, 0)
        board.clearContents()
        board.setString(id + "\r\n", forType: .string)
        XCTAssertTrue(editor.readSelection(from: board, type: .string))
        await Task.yield()
        XCTAssertEqual(AccountProcess.chromeID(value), id)
    }

    @MainActor
    func testOwnedAccountProcess() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["POTOK_TEST_NODE"] == "1")
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let other = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {
            try? files.removeItem(at: root)
            try? files.removeItem(at: other)
        }
        let port = UInt16.random(in: 49152...65535)
        let owner = AccountProcess(port: port)
        let api = try await owner.start(testRoot: root)
        let extensionID = try XCTUnwrap(AccountProcess.chromeID(" abcdefghijklmnopabcdefghijklmnop\n"))
        let link = try await owner.chrome(.start(extensionID))
        XCTAssertNotNil(link.code)
        _ = try await owner.chrome(.disconnect)
        do { _ = try await api.playlists(.spotify); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .http(401)) }
        let conflict = AccountProcess(port: port)
        do { _ = try await conflict.start(testRoot: other); XCTFail() }
        catch { XCTAssertTrue(error is AccountProcess.Failure) }
        let status = try await api.status()
        XCTAssertNil(status.accounts.spotify)
        XCTAssertNil(status.accounts.youtube)
        let client = root.appendingPathComponent("client.json")
        try Data(#"{"web":{}}"#.utf8).write(to: client)
        do { try await owner.configureGoogle(client); XCTFail() } catch is DecodingError {}
        let fixture = #"{"installed":{"client_id":"123-demo.apps.googleusercontent.com","client_secret":"synthetic-only","auth_uri":"https://invalid.example"}}"#
        try Data(fixture.utf8).write(to: client)
        try await owner.configureGoogle(client)
        let configured = try await api.status()
        XCTAssertTrue(configured.configured.youtube)
        XCTAssertNil(configured.accounts.youtube)
        try await api.disconnect(.spotify)
        let panel = AccountPanel(api: api)
        await panel.perform(.refresh)
        XCTAssertFalse(panel.canConnect(.spotify))
        await panel.perform(.configure(String(repeating: "a", count: 32), replacing: false))
        XCTAssertEqual(panel.notice, .saved)
        XCTAssertTrue(panel.canConnect(.spotify))
        let replacementID = String(repeating: "b", count: 32)
        await panel.perform(.configure(replacementID, replacing: false))
        XCTAssertEqual(panel.notice, .conflict)
        await panel.perform(.configure(replacementID, replacing: true))
        XCTAssertEqual(panel.notice, .saved)
        XCTAssertNil(panel.account(.spotify))
        try await owner.stop()
        let profile = root.appendingPathComponent("PotokNativeAccounts-v1")
        XCTAssertFalse(files.fileExists(atPath: profile.appendingPathComponent("session.lock").path))
        let state = profile.appendingPathComponent("state.json")
        XCTAssertEqual(try files.attributesOfItem(atPath: state.path)[.posixPermissions] as? Int, 0o600)
        let replacement = AccountProcess(port: port)
        let reopened = try await replacement.start(testRoot: root)
        do { _ = try await api.status(); XCTFail() }
        catch { XCTAssertEqual(error as? AccountConnection.Failure, .offline) }
        let fresh = try await reopened.status()
        XCTAssertNil(fresh.accounts.spotify)
        XCTAssertTrue(fresh.configured.spotify)
        XCTAssertFalse(fresh.configured.youtube)
        try await replacement.stop()
    }
}
#endif

#if DEBUG
extension AccountConnectionTests {
    @MainActor
    func testPanelUsesEngineStatusAndRequiresConfiguredService() async throws {
        XCTAssertFalse(AccountConnection.validClientID(String(repeating: "a", count: 31) + "\n"))
        XCTAssertFalse(AccountConnection.validClientID("bad"))
        var paths: [String] = []
        let api = try AccountConnection(port: 4317, transport: { request in
            paths.append(request.url!.path)
            if request.httpMethod == "POST" { return (Data(#"{"ok":true}"#.utf8), 200) }
            if paths.count > 3 { return (Data(), 403) }
            let account = paths.count == 1 ? #"{"name":"Fixture"}"# : "null"
            let json = #"{"configured":{"spotify":false,"youtube":true},"accounts":{"spotify":null,"youtube":\#(account)},"youtubeApiConnected":false,"spotifyBrowserOnline":false}"#
            return (Data(json.utf8), 200)
        }, open: { _ in XCTFail(); return false })
        let panel = AccountPanel(api: api)
        await panel.perform(.refresh)
        XCTAssertEqual(panel.account(.youtube)?.name, "Fixture")
        await panel.perform(.connect(.spotify))
        XCTAssertEqual(paths, ["/api/status"])
        await panel.perform(.disconnect(.youtube))
        XCTAssertEqual(paths, ["/api/status", "/api/disconnect/youtube", "/api/status"])
        XCTAssertTrue(panel.canConnect(.youtube))
        await panel.perform(.refresh)
        XCTAssertEqual(panel.notice, .denied)
        XCTAssertNil(panel.status)
    }
}
#endif

extension AccountConnectionTests {
    @MainActor
    func testPrivateYouTubeTargetRequiresSeparateConfirmation() async throws {
        let ticket = UUID().uuidString.lowercased()
        var posts = 0
        var lost = false
        let api = try AccountConnection(port: 4317, transport: { req in
            XCTAssertEqual(req.url?.path, "/api/preview/youtube-target")
            XCTAssertEqual(req.httpMethod, "POST")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(req.httpBody)) as? [String: Any])
            if body["name"] as? String == "Fixture" {
                XCTAssertNil(body["confirmed"])
                return (Data("""
                {"ticket":"\(ticket)","name":"Fixture","channel":"Channel"}
                """.utf8), 200)
            }
            XCTAssertEqual(body["ticket"] as? String, ticket)
            XCTAssertEqual(body["confirmed"] as? Bool, true)
            posts += 1
            if lost { throw URLError(.timedOut) }
            return (Data(#"{"id":"PL_created","name":"Fixture"}"#.utf8), 200)
        })
        _ = try await api.prepareTarget(" Fixture ") // Cancel before confirmation.
        XCTAssertEqual(posts, 0)
        let plan = try await api.prepareTarget("Fixture")
        XCTAssertEqual(plan.channel, "Channel")
        let item = try await api.createTarget(plan)
        XCTAssertEqual(item.id, "PL_created")
        lost = true
        let uncertain = try await api.prepareTarget("Fixture")
        do { _ = try await api.createTarget(uncertain); XCTFail() }
        catch AccountConnection.Failure.offline {}
        XCTAssertEqual(posts, 2)
    }

    @MainActor
    func testOfficialPlaylistReads() async throws {
        let replies: [(Int, String, AccountConnection.Failure?)] = [
            (200, #"[{"id":"one","name":"Fixture","count":null}]"#, nil),
            (200, "[]", nil), (401, "{}", .http(401)), (403, "{}", .forbidden),
            (403, #"{"error":"Spotify Premium не подтверждён."}"#, .premiumUnverified),
            (429, "{}", .http(429)), (200, "{}", .malformed)
        ]
        for (code, body, expected) in replies {
            let client = try AccountConnection(port: 4317, transport: { request in
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertNil(request.httpBody)
                XCTAssertEqual(request.url?.absoluteString, "http://127.0.0.1:4317/api/playlists?provider=spotify")
                return (Data(body.utf8), code)
            }, open: { _ in XCTFail(); return false })
            do {
                let rows = try await client.playlists(.spotify)
                XCTAssertNil(expected)
                XCTAssertEqual(rows.map(\.id), body == "[]" ? [] : ["one"])
                XCTAssertNil(rows.first?.count)
            } catch {
                XCTAssertNotNil(expected)
                XCTAssertEqual(error as? AccountConnection.Failure, expected)
            }
        }
    }
}

extension AccountConnectionTests {
    @MainActor
    func testSelectedPlaylistPositions() async throws {
        let client = try AccountConnection(port: 4317, transport: { req in
            XCTAssertEqual(req.httpMethod, "GET")
            XCTAssertEqual(req.url?.query, "provider=youtube&id=PL_fixture")
            let rows = #"[{"position":1,"title":"A","artist":"","unavailable":false},{"position":2,"title":"","artist":"","unavailable":true},{"position":3,"title":"A","artist":"","unavailable":false}]"#
            return (Data(rows.utf8), 200)
        }, open: { _ in XCTFail(); return false })
        let list = AccountConnection.Playlist(id: "PL_fixture", name: "Fixture", count: 3)
        let rows = try await client.tracks(.youtube, playlist: list)
        XCTAssertEqual(rows.map(\.id), [1, 2, 3])
        XCTAssertTrue(rows[1].unavailable)
        XCTAssertFalse(AccountConnection.validTrackPath("/api/tracks?provider=youtube&id=PL_fixture&demo=1"))
    }
}
