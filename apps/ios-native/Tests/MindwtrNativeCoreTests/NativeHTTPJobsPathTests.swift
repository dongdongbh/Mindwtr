import XCTest
import Foundation
import Darwin
@testable import MindwtrNativeCore

private final class SilentListener {
    let port: UInt16
    private let descriptor: Int32

    init() throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw HostFailure("Listener socket is unavailable") }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = 0
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard bound == 0, listen(fd, 16) == 0 else { Darwin.close(fd); throw HostFailure("Listener is unavailable") }
        var actual = sockaddr_in(), length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &actual) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
        }
        descriptor = fd
        port = UInt16(bigEndian: actual.sin_port)
    }

    deinit { Darwin.close(descriptor) }
}

private final class OutOfRangeStatusProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 600, httpVersion: "HTTP/1.1", headerFields: ["Content-Length": "0"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() { }
}

private final class HTTPReports: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [(event: String, fields: [String: String])] = []
    func add(_ event: String, _ fields: [String: String]) { lock.lock(); items.append((event, fields)); lock.unlock() }
    var all: [(event: String, fields: [String: String])] { lock.lock(); defer { lock.unlock() }; return items }
}

final class NativeHTTPJobsPathTests: XCTestCase {
    private static let unansweredFields: Set<String> = ["phase", "interface", "pathStatus", "expensive", "constrained", "reused",
                                                         "family", "privateAddress", "elapsedMs", "queuedMs", "outcome", "suppressed"]

    private func request(_ url: String) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: ["url": url, "method": "GET", "redirect": "follow", "headers": [] as [Any]]), as: UTF8.self)
    }

    private func reported(_ reports: HTTPReports, count: Int = 1) async throws -> [[String: String]] {
        for _ in 0..<500 {
            let found = reports.all.filter { $0.event == "unanswered" }.map(\.fields)
            if found.count >= count { return found }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        throw HostFailure("The unanswered request was not reported")
    }

    private func answer(_ jobs: NativeHTTPJobs) async throws -> [String: Any] {
        for _ in 0..<500 {
            if let reply = try jobs.next() {
                if reply.body { _ = try jobs.body() }
                return try XCTUnwrap(NativeJSON.jsonObject(with: Data(reply.json.utf8)) as? [String: Any])
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        throw HostFailure("HTTP answer did not arrive")
    }

    func testAbortedRequestToASilentServerReportsTheSentPhaseWithoutTheAddress() async throws {
        let listener = try SilentListener(), reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        let id = try jobs.submit(request("http://127.0.0.1:\(listener.port)/v1/data"))
        try await Task.sleep(nanoseconds: 200_000_000)
        jobs.abort(id)
        let fields = try await reported(reports)[0]
        XCTAssertEqual(Set(fields.keys), Self.unansweredFields)
        XCTAssertEqual(fields["phase"], "sent")
        XCTAssertEqual(fields["outcome"], "cancelled")
        XCTAssertEqual(fields["family"], "ipv4")
        XCTAssertEqual(fields["privateAddress"], "true")
        XCTAssertEqual(fields["reused"], "false")
        XCTAssertEqual(fields["suppressed"], "0")
        XCTAssertGreaterThanOrEqual(Int(fields["elapsedMs"] ?? "") ?? -1, 150)
        XCTAssertFalse(fields.values.contains { $0.contains("127.0.0.1") || $0.contains("v1/data") })
        XCTAssertEqual(reports.all.map(\.event), ["local-http", "unanswered"])
        let answered = try await answer(jobs)
        XCTAssertEqual(answered["error"] as? String, "Request cancelled")
    }

    func testHTTPSRequestWhoseHandshakeNeverFinishesReportsTheLookedUpAddressClass() async throws {
        let listener = try SilentListener(), reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        let id = try jobs.submit(request("https://127.0.0.1:\(listener.port)/v1/data"))
        try await Task.sleep(nanoseconds: 300_000_000)
        jobs.abort(id)
        let fields = try await reported(reports)[0]
        XCTAssertEqual(fields["phase"], "connect")
        XCTAssertEqual(fields["family"], "ipv4")
        XCTAssertEqual(fields["privateAddress"], "true")
        XCTAssertEqual(fields["outcome"], "cancelled")
        XCTAssertEqual(reports.all.map(\.event), ["unanswered"])
    }

    func testAnUnresolvableNameReportsTheDNSPhase() async throws {
        let reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        _ = try jobs.submit(request("https://mindwtr-\(UUID().uuidString.lowercased()).invalid/v1/data"))
        let fields = try await reported(reports)[0]
        XCTAssertEqual(fields["phase"], "dns")
        XCTAssertEqual(fields["family"], "none")
        XCTAssertEqual(fields["privateAddress"], "unknown")
        XCTAssertEqual(fields["outcome"], "failed")
    }

    func testABlockOfUnansweredRequestsWritesOneReport() async throws {
        let listener = try SilentListener(), reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        for _ in 0..<3 {
            let id = try jobs.submit(request("http://127.0.0.1:\(listener.port)/v1/data"))
            try await Task.sleep(nanoseconds: 50_000_000)
            jobs.abort(id)
            _ = try await answer(jobs)
        }
        let first = try await reported(reports)
        XCTAssertEqual(first.count, 1)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(reports.all.filter { $0.event == "unanswered" }.count, 1)
    }

    func testAFifthRequestWaitsForASlotAndCanBeCancelledWhileWaiting() async throws {
        let stalled = try SilentListener(), listener = try SilentListener(), reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        for _ in 0..<4 { _ = try jobs.submit(request("https://127.0.0.1:\(stalled.port)/v1/data")) }
        let waiting = try jobs.submit(request("http://127.0.0.1:\(listener.port)/v1/data"))
        try await Task.sleep(nanoseconds: 200_000_000)
        jobs.abort(waiting)
        let answered = try await answer(jobs)
        XCTAssertEqual(answered["id"] as? String, waiting)
        XCTAssertEqual(answered["error"] as? String, "Request cancelled")
        let queued = try await reported(reports)[0]
        XCTAssertEqual(queued["phase"], "queued")
        XCTAssertEqual(queued["outcome"], "cancelled")
        XCTAssertGreaterThanOrEqual(Int(queued["queuedMs"] ?? "") ?? -1, 150)
        XCTAssertEqual(queued["queuedMs"], queued["elapsedMs"])
        _ = try jobs.submit(request("http://127.0.0.1:\(listener.port)/v1/data"))
        XCTAssertEqual(jobs.counters.jobs, 5)
        jobs.cancelAndDrain()
        XCTAssertEqual(jobs.counters.running, 0)
    }

    func testWithTwoStalledRequestsAThirdStartsAtOnce() async throws {
        let stalled = try SilentListener(), listener = try SilentListener(), reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        for _ in 0..<2 { _ = try jobs.submit(request("https://127.0.0.1:\(stalled.port)/v1/data")) }
        let third = try jobs.submit(request("http://127.0.0.1:\(listener.port)/v1/data"))
        try await Task.sleep(nanoseconds: 200_000_000)
        jobs.abort(third)
        let fields = try await reported(reports)[0]
        XCTAssertEqual(fields["phase"], "sent")
        XCTAssertEqual(fields["queuedMs"], "0")
    }

    func testAQueuedRequestReportsItsWaitInsideItsElapsedTime() async throws {
        let stalled = try SilentListener(), listener = try SilentListener(), reports = HTTPReports()
        let jobs = NativeHTTPJobs(registry: NativeAttachmentLocalRequests())
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        let holders = try (0..<4).map { _ in try jobs.submit(request("https://127.0.0.1:\(stalled.port)/v1/data")) }
        let fifth = try jobs.submit(request("http://127.0.0.1:\(listener.port)/v1/data"))
        try await Task.sleep(nanoseconds: 200_000_000)
        jobs.abort(holders[0])
        let freed = try await answer(jobs)
        XCTAssertEqual(freed["id"] as? String, holders[0])
        try await Task.sleep(nanoseconds: 200_000_000)
        jobs.abort(fifth)
        var sent: [String: String]?
        for _ in 0..<500 {
            sent = reports.all.first { $0.event == "unanswered" && $0.fields["phase"] == "sent" }?.fields
            if sent != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let fields = try XCTUnwrap(sent)
        let queuedMs = Int(fields["queuedMs"] ?? "") ?? -1, elapsedMs = Int(fields["elapsedMs"] ?? "") ?? -1
        XCTAssertGreaterThanOrEqual(queuedMs, 150)
        XCTAssertGreaterThanOrEqual(elapsedMs, queuedMs + 150)
    }

    func testAResponseRefusedOnArrivalIsNotReportedAsUnanswered() async throws {
        let reports = HTTPReports(), configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OutOfRangeStatusProtocol.self]
        let jobs = NativeHTTPJobs(voiceRegistry: NativeAttachmentLocalRequests(), configuration: configuration)
        defer { jobs.shutdown() }
        jobs.setReport { reports.add($0, $1) }
        _ = try jobs.submit(request("https://refused-\(UUID().uuidString.lowercased()).invalid/v1/data"))
        let answered = try await answer(jobs)
        XCTAssertEqual(answered["error"] as? String, "Network request failed")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reports.all.filter { $0.event == "unanswered" }.count, 0)
    }

    func testAddressClassKeepsOnlyTheFamilyAndWhetherItIsPrivate() {
        let cases: [(String?, String)] = [
            ("192.168.1.5", "ipv4/true"), ("10.0.0.2", "ipv4/true"), ("172.16.0.1", "ipv4/true"), ("172.32.0.1", "ipv4/false"),
            ("127.0.0.1", "ipv4/true"), ("169.254.3.4", "ipv4/true"), ("100.64.0.1", "ipv4/true"), ("8.8.8.8", "ipv4/false"),
            ("::ffff:192.168.1.5", "ipv4/true"), ("fd12::1", "ipv6/true"), ("fe80::1%en0", "ipv6/true"), ("::1", "ipv6/true"),
            ("2001:db8::1", "ipv6/false"), (nil, "none/unknown"), ("", "none/unknown"),
        ]
        for (address, expected) in cases {
            let result = NativeHTTPJobs.addressClass(address)
            XCTAssertEqual("\(result.family)/\(result.privateAddress)", expected, address ?? "nil")
        }
    }
}
