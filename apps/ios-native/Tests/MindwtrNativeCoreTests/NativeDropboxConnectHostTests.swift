import Darwin
import Foundation
import Security
import XCTest
@testable import MindwtrNativeCore

private final class DropboxConnectTokenEndpoint: URLProtocol {
    private static let lock = NSLock()
    private static var bodies: [String] = []
    private static var unexpected = 0
    static func reset() { lock.lock(); bodies = []; unexpected = 0; lock.unlock() }
    static var observed: (bodies: [String], unexpected: Int) { lock.lock(); defer { lock.unlock() }; return (bodies, unexpected) }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; body.append(buffer, count: count) }
        }
        Self.lock.lock()
        if request.httpMethod == "POST", request.url?.absoluteString == "https://api.dropboxapi.com/oauth2/token" {
            Self.bodies.append(String(decoding: body, as: UTF8.self))
        } else { Self.unexpected += 1 }
        Self.lock.unlock()
        let bytes = Data("{\"error\":\"invalid_grant\",\"error_description\":\"code doesn't exist or has expired\"}".utf8)
        let response = HTTPURLResponse(url: request.url!, statusCode: 400, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json", "Content-Length": String(bytes.count)])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: bytes); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class NativeDropboxConnectHostTests: XCTestCase {
    private var root: URL!
    private var bundle: URL!
    private let namespace = "tech.dongdongbh.mindwtr.dropbox-connect-tests"
    private let verifier = String(repeating: "v", count: 43)
    private var container: URL { root.appendingPathComponent("container", isDirectory: true) }
    private var manifest: URL {
        container.appendingPathComponent("Library/Application Support/\(namespace)/RCTAsyncLocalStorage_V1/manifest.json")
    }

    override func setUpWithError() throws {
        guard let path = ProcessInfo.processInfo.environment["MINDWTR_CORE_BUNDLE"]
            ?? Bundle.main.url(forResource: "core-host", withExtension: "js")?.path else {
            throw XCTSkip("Build the production core-host.js and set MINDWTR_CORE_BUNDLE")
        }
        bundle = URL(fileURLWithPath: path)
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let fixture = base.appendingPathComponent("NativeDropboxConnectHostTests/" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: fixture, withIntermediateDirectories: true)
        guard let physical = Darwin.realpath(fixture.path, nil) else { throw HostFailure("Dropbox connect fixture root is unavailable") }
        defer { free(physical) }
        root = URL(fileURLWithPath: String(cString: physical), isDirectory: true)
        DropboxConnectTokenEndpoint.reset()
    }

    override func tearDownWithError() throws {
        if let root { try FileManager.default.removeItem(at: root) }
    }

    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }

    private func object(_ value: String) throws -> [String: Any] {
        try XCTUnwrap(NativeJSON.jsonObject(with: Data(value.utf8)) as? [String: Any])
    }

    private func id() -> String { UUID().uuidString.lowercased() }

    func testConnectSendsTheNativeGrantToTheTokenEndpointAndReportsTheRefusal() async throws {
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json(["@mindwtr_sync_backend": "off"]).utf8).write(to: manifest)
        let configuration = try NativeDropboxConfiguration(clientID: "SyntheticPublic123", redirectURI: "mindwtr-native-dev://redirect")
        let verifier = verifier
        let binding = NativeDropboxAuthorizationBinding(configuration: configuration, isCurrent: { true }, authorize: { requestID in
            NativeDropboxAuthorizationGrant(requestID: requestID, clientID: configuration.clientID, redirectURI: configuration.redirectURI,
                code: "synthetic-code", codeVerifier: verifier)
        }, cancel: { _ in })
        let faults = HostIOFaults()
        let session = URLSessionConfiguration.ephemeral
        session.protocolClasses = [DropboxConnectTokenEndpoint.self]
        faults.httpConfiguration = session
        faults.secretService = "mindwtr.native-keychain.fixture." + id()
        faults.secretStatus = { operation, _ in operation == "get" ? errSecItemNotFound : errSecSuccess }
        let host = CoreHost(databaseURL: root.appendingPathComponent("core.sqlite"), bundleURL: bundle, faults: faults,
            deviceStorage: (containerURL: container, bundleIdentifier: namespace), dropboxAuthorization: binding)
        addTeardownBlock { await host.close() }
        _ = try await host.start()

        let opened = try object(await host.foregroundSync(command: "openSyncSettings", requestJSON: "{}"))
        XCTAssertEqual(opened["ok"] as? Bool, true)
        let selected = try object(await host.foregroundSync(command: "selectSyncBackend",
            requestJSON: try json(["requestId": id(), "option": "dropbox"])))
        XCTAssertEqual(selected["ok"] as? Bool, true, "\(selected)")
        let connected = try object(await host.foregroundSync(command: "connectDropbox", requestJSON: try json(["requestId": id()])))

        let observed = DropboxConnectTokenEndpoint.observed
        XCTAssertEqual(observed.unexpected, 0)
        XCTAssertEqual(observed.bodies.count, 1, "Connect must exchange the native grant at the token endpoint")
        let form = Dictionary(uniqueKeysWithValues: (URLComponents(string: "?" + (observed.bodies.first ?? ""))?.queryItems ?? [])
            .map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(form["grant_type"], "authorization_code")
        XCTAssertEqual(form["code"], "synthetic-code")
        XCTAssertEqual(form["code_verifier"], verifier)
        XCTAssertEqual(form["client_id"], "SyntheticPublic123")
        XCTAssertEqual(form["redirect_uri"], "mindwtr-native-dev://redirect")
        XCTAssertEqual(connected["ok"] as? Bool, true, "\(connected)")
        let toasts = try XCTUnwrap((connected["value"] as? [String: Any])?["toasts"] as? [[String: Any]])
        XCTAssertEqual(toasts.map { $0["tone"] as? String }, ["error"])
        XCTAssertTrue((toasts.first?["message"] as? String ?? "").contains("token exchange failed"), "\(toasts)")
    }
}
