import Foundation
import XCTest
@testable import MindwtrNativeCore

private final class LinkTitlePageProtocol: URLProtocol {
    struct Reply { let status: Int; let headers: [String: String]; let body: Data; let redirect: String? }
    private static let lock = NSLock()
    private static var reply: Reply?
    private static var seen: [URLRequest] = []
    static var requests: [URLRequest] { lock.lock(); defer { lock.unlock() }; return seen }
    static func install(_ value: Reply) { lock.lock(); reply = value; seen = []; lock.unlock() }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); let reply = Self.reply; Self.seen.append(request); Self.lock.unlock()
        guard let reply, let url = request.url else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)); return }
        let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)!
        if let target = reply.redirect, let next = URL(string: target) {
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: next), redirectResponse: response)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if !reply.body.isEmpty { client?.urlProtocol(self, didLoad: reply.body) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class NativeLinkTitleFetchTests: XCTestCase {
    private func configuration() -> URLSessionConfiguration {
        let configuration = NativeLinkTitleFetch.configuration()
        configuration.protocolClasses = [LinkTitlePageProtocol.self]
        return configuration
    }

    private func html(_ status: Int = 200, type: String = "text/html; charset=utf-8", body: String = "<title>Story</title>",
                      redirect: String? = nil) {
        LinkTitlePageProtocol.install(.init(status: status, headers: ["Content-Type": type], body: Data(body.utf8), redirect: redirect))
    }

    func testReadsAnHTMLPageWithoutCookiesAndAsksOnlyForHTML() async {
        html()
        let outcome = await NativeLinkTitleFetch.page("https://news.mindwtr.app/story", configuration: configuration())
        XCTAssertEqual(outcome, .page("<title>Story</title>"))
        let request = try? XCTUnwrap(LinkTitlePageProtocol.requests.first)
        XCTAssertEqual(LinkTitlePageProtocol.requests.count, 1)
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Accept"), "text/html, application/xhtml+xml")
        XCTAssertNil(request?.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNil(request?.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(request?.httpShouldHandleCookies, false)
        XCTAssertNil(NativeLinkTitleFetch.configuration().httpCookieStorage)
        XCTAssertEqual(NativeLinkTitleFetch.configuration().timeoutIntervalForResource, 4)
    }

    func testNamesMindwtrInTheUserAgentLikeRNSoWikipediaServesThePage() async {
        html(body: "<html><head><title>Getting Things Done - Wikipedia</title></head></html>")
        let outcome = await NativeLinkTitleFetch.page("https://en.wikipedia.org/wiki/Getting_Things_Done", configuration: configuration())
        XCTAssertEqual(outcome, .page("<html><head><title>Getting Things Done - Wikipedia</title></head></html>"))
        XCTAssertEqual(LinkTitlePageProtocol.requests.first?.value(forHTTPHeaderField: "User-Agent"),
                       "Mindwtr (iOS; +https://github.com/dongdongbh/Mindwtr)")
    }

    func testKeepsAtMost128KiBOfThePage() async {
        html(body: "<title>Long</title>" + String(repeating: "a", count: 200_000))
        guard case .page(let page) = await NativeLinkTitleFetch.page("https://news.mindwtr.app/long", configuration: configuration()) else {
            return XCTFail("Expected a page")
        }
        XCTAssertEqual(page.utf8.count, NativeLinkTitleFetch.maximumBytes)
        XCTAssertTrue(page.hasPrefix("<title>Long</title>"))
    }

    func testRefusesErrorsOtherContentTypesAndRedirects() async {
        html(404)
        let missing = await NativeLinkTitleFetch.page("https://news.mindwtr.app/missing", configuration: configuration())
        XCTAssertEqual(missing, .refused)
        html(type: "application/json")
        let json = await NativeLinkTitleFetch.page("https://news.mindwtr.app/json", configuration: configuration())
        XCTAssertEqual(json, .refused)
        html(type: "text/htmlx")
        let odd = await NativeLinkTitleFetch.page("https://news.mindwtr.app/odd", configuration: configuration())
        XCTAssertEqual(odd, .refused)
        html(301, redirect: "https://elsewhere.mindwtr.app/")
        let moved = await NativeLinkTitleFetch.page("https://news.mindwtr.app/moved", configuration: configuration())
        XCTAssertNotEqual(moved, .page("<title>Story</title>"))
        XCTAssertFalse(LinkTitlePageProtocol.requests.contains { $0.url?.host == "elsewhere.mindwtr.app" })
    }

    func testNeverRequestsNonHTTPAddressesOrAddressesWithCredentials() async {
        html()
        for address in ["ftp://news.mindwtr.app/story", "file:///etc/hosts", "mailto:a@b.c", "https://user:pw@news.mindwtr.app/", "not a url"] {
            let outcome = await NativeLinkTitleFetch.page(address, configuration: configuration())
            XCTAssertEqual(outcome, .refused, address)
        }
        XCTAssertTrue(LinkTitlePageProtocol.requests.isEmpty)
    }

    func testHTMLContentTypeMatchesRNsRule() {
        for value in ["text/html", "TEXT/HTML; charset=utf-8", "application/xhtml+xml", "text/html ;q=1", "text/html  "] {
            XCTAssertTrue(NativeLinkTitleFetch.htmlContentType(value), value)
        }
        for value in [nil, "", "text/plain", "text/htmlx", "application/xhtml+xml2", " text/html"] as [String?] {
            XCTAssertFalse(NativeLinkTitleFetch.htmlContentType(value), value ?? "nil")
        }
    }
}
