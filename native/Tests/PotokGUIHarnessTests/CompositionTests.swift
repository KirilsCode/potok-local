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
