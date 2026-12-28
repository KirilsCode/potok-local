import Foundation
import XCTest
@testable import Potok

final class DemoAPITests: XCTestCase {
    private func fixture(_ path: String, _ json: String, code: Int = 200) throws -> DemoAPI {
        try DemoAPI(port: 4321) { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertNil(request.httpBody)
            XCTAssertEqual(request.url?.absoluteString, "http://127.0.0.1:4321/api/" + path)
            return (Data(json.utf8), code)
        }
    }

    func testDemoReads() async throws {
        let statusAPI = try fixture("status?demo=1", """
        {"version":"1.9.15","configured":{"spotify":false,"youtube":false},
         "accounts":{"spotify":{"name":"Демо-библиотека"},"youtube":{"name":"Демо-библиотека"}}}
        """)
        let status = try await statusAPI.status()
        XCTAssertEqual(status.version, "1.9.15")
        XCTAssertEqual(status.accounts.spotify.name, "Демо-библиотека")
        XCTAssertEqual(status.accounts.youtube.name, "Демо-библиотека")

        let source = try fixture("playlists?provider=spotify&demo=1",
                                 #"[{"id":"sp-slow","name":"Тихий час","count":8}]"#)
        let destination = try fixture("playlists?provider=youtube&demo=1&lang=en",
                                      #"[{"id":"yt-night","name":"Night Radio","count":7}]"#)
        let lists = try await source.playlists(.spotify)
        let targets = try await destination.playlists(.youtube, language: .en)
        XCTAssertEqual(lists.first?.id, "sp-slow")
        XCTAssertEqual(lists.first?.count, 8)
        XCTAssertEqual(targets.first?.id, "yt-night")
        XCTAssertEqual(targets.first?.name, "Night Radio")
        XCTAssertEqual(targets.first?.count, 7)
    }

    func testFailures() async throws {
        for port in [-1, 0, 65536] {
            XCTAssertThrowsError(try DemoAPI(port: port))
        }
        let path = "status?demo=1"
        let cases: [(DemoAPI, DemoAPI.Failure)] = [
            (try fixture(path, #"{"error":"Select a music service."}"#, code: 400),
             .badRequest("Select a music service.")),
            (try fixture(path, #"{"error":"Forbidden"}"#, code: 403), .forbidden("Forbidden")),
            (try fixture(path, "", code: 302), .http(302)),
            (try fixture(path, #"{"version":1}"#), .invalidResponse),
            (try DemoAPI(port: 4321) { _ in throw URLError(.cannotConnectToHost) },
             .connection(.cannotConnectToHost)),
            (try DemoAPI(port: 4321) { _ in throw URLError(.timedOut) }, .connection(.timedOut))
        ]
        for (api, expected) in cases {
            do {
                _ = try await api.status()
                XCTFail("Expected \(expected)")
            } catch let failure as DemoAPI.Failure {
                XCTAssertEqual(failure, expected)
            }
        }
    }
}
