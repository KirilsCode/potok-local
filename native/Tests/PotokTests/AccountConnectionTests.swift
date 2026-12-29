import XCTest
@testable import Potok

final class AccountConnectionTests: XCTestCase {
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
