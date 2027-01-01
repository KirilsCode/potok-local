import AppKit
import SwiftUI
import XCTest
@testable import Potok

// Isolated composition only. This target is never included in a Preview app.
final class CompositionTests: XCTestCase {
    @MainActor
    func testProductionComparisonControlsWithTwelveSyntheticRows() async throws {
        let source = UUID().uuidString
        let draft = try JSONDecoder().decode(AccountConnection.Preview.self, from:Data("""
        {"id":"\(UUID())","source":"csv","sourceId":"old","dest":"youtube","targetId":"PL_fixture",
         "importPartial":false,"status":"ready","processed":12,"revision":3}
        """.utf8))
        let rows = (1...12).map { AccountProcess.CSVRow(importId:source, partial:false,
            row:$0+1, position:$0, title:"Cut\($0)", artist:"Fixture", ids:[:], unavailable:false) }
        let ids = Dictionary(uniqueKeysWithValues:rows.map { ($0.position, String(format:"rightvid%03d",$0.position)) })
        var calls = 0
        let api = try AccountConnection(port:4317, transport:{ _ in
            calls += 1
            throw AccountConnection.Failure.forbidden
        }, open:{ _ in XCTFail("External browser must not open"); return false })
        let panel = AccountPanel(api:api)
        _ = NSApplication.shared
        let view = CSVSyncControls(api:api, panel:panel, draft:draft, rows:rows, ids:ids,
                                   account:"Synthetic", accountGeneration:0, ru:false)
        let host = NSHostingView(rootView:view)
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:520,height:490),
                              styleMask:[.titled], backing:.buffered, defer:false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        let image = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in:host.bounds))
        host.cacheDisplay(in:host.bounds, to:image)
        XCTAssertGreaterThan(image.pixelsWide, 0)
        XCTAssertEqual(rows.map(\.position), Array(1...12))
        XCTAssertEqual(ids.count, 12)
        XCTAssertEqual(calls, 0)
        window.orderOut(nil)
    }

    @MainActor
    func testSubsetWindowTransportAndJournal() async throws {
        let fixture = try SubsetWindowFixture()
        defer { try? FileManager.default.removeItem(at:fixture.root) }
        let api = try AccountConnection(port:4317, transport:fixture.send)
        let first = AccountConnection.CSVSubsetConsent()
        let chosen = Array(1...10)
        await first.prepare(api, fixture.draft, rows:fixture.rows, full:fixture.ids,
                            selected:chosen, ownerContext:"fixture")
        XCTAssertEqual(first.items.map(\.position), chosen)
        await first.apply(api, fixture.draft, rows:fixture.rows, full:fixture.ids,
                          selected:chosen, ownerContext:"fixture", approved:true)
        await first.refreshStatus(api, ownerContext:"fixture")
        XCTAssertEqual(first.outcomes.count, 10)
        await first.stop(api, ownerContext:"fixture")
        XCTAssertTrue(first.stopRequested)
        let remaining = try await api.missingPlan(fixture.draft, rows:fixture.rows)
        XCTAssertEqual(remaining.keys.sorted(), [11,12])
        let second = AccountConnection.CSVSync()
        await second.prepare(api, fixture.draft, fixture.rows, ids:remaining)
        XCTAssertEqual(fixture.starts, [chosen])
        await second.confirm(api)
        await second.refresh(api)
        XCTAssertEqual(second.outcomes, [11:.accepted,12:.accepted])
        XCTAssertEqual(try fixture.history(), [chosen,[11,12]])
    }

    @MainActor
    func testInteractiveSubsetTransfer() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["POTOK_MANUAL_SUBSET_GUI"] == "1")
        let fixture = try SubsetWindowFixture()
        defer { try? FileManager.default.removeItem(at:fixture.root) }
        let api = try AccountConnection(port:4317, transport:fixture.send, open:{ _ in
            XCTFail("Unexpected browser action")
            return false
        })
        let panel = AccountPanel(api:api)
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let window = NSWindow(contentRect:NSRect(x:100,y:100,width:620,height:580),
                              styleMask:[.titled,.resizable], backing:.buffered, defer:false)
        window.title = "Potok · Synthetic subset fixture"
        window.contentView = NSHostingView(rootView:SubsetFixtureWindow(fixture:fixture, api:api, panel:panel))
        window.makeKeyAndOrderFront(nil)
        app.activate(ignoringOtherApps:true)
        defer { window.orderOut(nil) }
        // Await a human operator while AppKit processes input. Standard CI skips this test.
        for _ in 0..<2400 {
            if fixture.finished { break }
            try await Task.sleep(nanoseconds:100_000_000)
        }
        XCTAssertTrue(fixture.finished, "Interactive session did not reach Finish")
        XCTAssertEqual(fixture.starts, [Array(1...10),[11,12]])
        XCTAssertEqual(fixture.accepted, Array(1...12))
        XCTAssertEqual(fixture.stops, 1)
        XCTAssertTrue(fixture.historyOpened)
    }

    @MainActor
    func testProductionAccountViewWithSyntheticTransportAndTwelveRows() async throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent("PotokGUIHarness-" + UUID().uuidString, isDirectory:true)
        try files.createDirectory(at:root, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
        defer { try? files.removeItem(at:root) }
        let source = UUID().uuidString
        let rows = (1...12).map { AccountProcess.CSVRow(importId:source, partial:false,
            row:$0+1, position:$0, title:"Cut\($0)", artist:"Fixture", ids:[:], unavailable:false) }
        let csv = "position,title,artist\n" + (1...12).map { "\($0),Cut\($0),Fixture" }.joined(separator:"\n")
        try Data(csv.utf8).write(to:root.appendingPathComponent("source.csv"), options:.atomic)
        var paths: [String] = []
        let api = try AccountConnection(port:4317, transport:{ request in
            paths.append(request.url?.path ?? "")
            guard request.httpMethod == "GET", request.url?.path == "/api/status" else {
                throw AccountConnection.Failure.forbidden
            }
            return (Data(#"{"configured":{"spotify":false,"youtube":true},"accounts":{"spotify":null,"youtube":{"name":"Synthetic"}},"youtubeApiConnected":true,"spotifyBrowserOnline":false}"#.utf8), 200)
        }, open:{ _ in XCTFail("External browser must not open"); return false })
        let panel = AccountPanel(api:api)
        await panel.perform(.refresh)
        XCTAssertEqual(panel.status?.accounts.youtube?.name, "Synthetic")
        _ = NSApplication.shared
        let host = NSHostingView(rootView:AccountScreen(panel:panel).environment(\.locale, Locale(identifier:"en")))
        host.frame = NSRect(x:0, y:0, width:900, height:620)
        host.layoutSubtreeIfNeeded()
        XCTAssertEqual(rows.map(\.position), Array(1...12))
        XCTAssertTrue(rows.allSatisfy { !$0.partial && $0.importId == source })
        var selection = AccountConnection.SyncSubsetSelection()
        selection.update(ids:Dictionary(uniqueKeysWithValues:rows.map { ($0.position, "synthetic-\($0.position)") }), context:source)
        for position in 1...10 { selection.set(position, selected:true) }
        selection.set(11, selected:true)
        XCTAssertEqual(selection.ordered, Array(1...10))
        for position in 1...10 { selection.set(position, selected:false) }
        selection.set(11, selected:true)
        selection.set(12, selected:true)
        XCTAssertEqual(selection.ordered, [11,12])
        XCTAssertEqual(paths, ["/api/status"])
        XCTAssertTrue(files.fileExists(atPath:root.appendingPathComponent("source.csv").path))
        XCTAssertEqual(host.frame.width, 900)
    }
}
