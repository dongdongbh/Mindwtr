import Darwin
import Foundation
import Security
import XCTest
@testable import MindwtrNativeCore

private final class DropboxAutomaticStore: @unchecked Sendable {
    private let lock = NSLock()
    private var files: [String: (bytes: Data, rev: String)] = [:]
    private var revision = 0
    private var unexpected: [String] = []
    private var uploads = 0
    var current = true
    var observed: (uploads: Int, unexpected: [String]) { lock.lock(); defer { lock.unlock() }; return (uploads, unexpected) }
    func text(_ path: String) -> String? { lock.lock(); defer { lock.unlock() }; return files[path].map { String(decoding: $0.bytes, as: UTF8.self) } }
    var isCurrent: Bool { lock.lock(); defer { lock.unlock() }; return current }
    func setCurrent(_ value: Bool) { lock.lock(); current = value; lock.unlock() }

    private func metadata(_ path: String, _ entry: (bytes: Data, rev: String)) -> [String: Any] {
        [".tag": "file", "rev": entry.rev, "path_lower": path, "path_display": path,
         "name": String(path.split(separator: "/").last ?? ""), "size": entry.bytes.count, "id": "id:" + path]
    }
    private func encoded(_ value: Any) -> Data { (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data() }
    private let missing = Data("{\"error_summary\":\"path/not_found/..\",\"error\":{\".tag\":\"path\",\"path\":{\".tag\":\"not_found\"}}}".utf8)

    func respond(_ request: URLRequest, body: Data) -> (Int, Data, [String: String]) {
        lock.lock(); defer { lock.unlock() }
        let url = request.url?.absoluteString ?? ""
        guard request.httpMethod == "POST" else { unexpected.append(url); return (400, Data(), [:]) }
        if url == "https://api.dropboxapi.com/oauth2/token" {
            return (200, Data("{\"access_token\":\"controlled-refreshed\",\"expires_in\":14400}".utf8), [:])
        }
        guard request.value(forHTTPHeaderField: "Authorization") == "Bearer controlled-refreshed" else { unexpected.append(url); return (401, Data(), [:]) }
        let header = request.value(forHTTPHeaderField: "Dropbox-API-Arg").map { Data($0.utf8) } ?? body
        let arg = (try? JSONSerialization.jsonObject(with: header)) as? [String: Any] ?? [:]
        let path = (arg["path"] as? String ?? "").lowercased()
        switch url {
        case "https://api.dropboxapi.com/2/files/get_metadata":
            guard let entry = files[path] else { return (409, missing, [:]) }
            return (200, encoded(metadata(path, entry)), [:])
        case "https://api.dropboxapi.com/2/files/list_folder":
            return (200, encoded(["entries": files.map { metadata($0.key, $0.value) }, "has_more": false, "cursor": "end"]), [:])
        case "https://content.dropboxapi.com/2/files/download":
            guard let entry = files[path] else { return (409, missing, [:]) }
            return (200, entry.bytes, ["Dropbox-API-Result": String(decoding: encoded(metadata(path, entry)), as: UTF8.self)])
        case "https://content.dropboxapi.com/2/files/upload":
            let mode = arg["mode"] as? [String: Any], tag = mode?[".tag"] as? String
            if tag == "add" && files[path] != nil || tag == "update" && files[path]?.rev != mode?["update"] as? String {
                return (409, Data("{\"error_summary\":\"path/conflict/..\",\"error\":{\".tag\":\"path\",\"path\":{\".tag\":\"conflict\"}}}".utf8), [:])
            }
            revision += 1; uploads += 1
            let entry = (bytes: body, rev: "rev" + String(revision)); files[path] = entry
            return (200, encoded(metadata(path, entry)), [:])
        case "https://api.dropboxapi.com/2/files/delete_v2":
            guard let entry = files.removeValue(forKey: path) else { return (409, missing, [:]) }
            return (200, encoded(["metadata": metadata(path, entry)]), [:])
        default:
            unexpected.append(url); return (400, Data(), [:])
        }
    }
}

private final class DropboxAutomaticProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var store: DropboxAutomaticStore?
    static func install(_ value: DropboxAutomaticStore) { lock.lock(); store = value; lock.unlock() }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); let state = Self.store; Self.lock.unlock()
        guard let state, let url = request.url else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)); return }
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; body.append(buffer, count: count) }
        }
        let (status, bytes, extra) = state.respond(request, body: body)
        var headers = ["Content-Type": "application/json", "Content-Length": String(bytes.count), "Date": HTTPURLResponse.dateFormatter.string(from: Date())]
        for (name, value) in extra { headers[name] = value }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: bytes); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private extension HTTPURLResponse {
    static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = TimeZone(identifier: "GMT")
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return formatter
    }()
}

final class NativeDropboxAutomaticSyncTests: XCTestCase {
    private var root: URL!
    private var bundle: URL!
    private let namespace = "tech.dongdongbh.mindwtr.dropbox-automatic-tests"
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
        let fixture = base.appendingPathComponent("NativeDropboxAutomaticSyncTests/" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: fixture, withIntermediateDirectories: true)
        guard let physical = Darwin.realpath(fixture.path, nil) else { throw HostFailure("Dropbox automatic fixture root is unavailable") }
        defer { free(physical) }
        root = URL(fileURLWithPath: String(cString: physical), isDirectory: true)
        #if os(macOS)
        bundle = try NativeSyntheticSecretFixture.makeBundle(source: bundle, directory: root)
        #endif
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

    private func capture(_ host: CoreHost, _ text: String) async throws {
        let opened = try object(await host.call("captureOpen"))
        let request = try json([json(["text": text, "options": XCTUnwrap(opened["options"]), "captureId": UUID().uuidString.lowercased(), "openAfterSave": false])])
        let saved = try object(await host.call("captureSubmit", argumentsJSON: request))
        XCTAssertEqual(saved["kind"] as? String, "saved")
    }

    func testStoredDropboxSyncsAutomaticallyOnStartupAndSkipsALeaveWithoutItsForegroundOwner() async throws {
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json(["@mindwtr_sync_backend": "cloud", "@mindwtr_cloud_provider": "dropbox",
            "@mindwtr_dropbox_tokens": try json(["accessToken": "expired-synthetic", "refreshToken": "controlled-refresh", "expiresAt": 0])]).utf8).write(to: manifest)
        let store = DropboxAutomaticStore()
        DropboxAutomaticProtocol.install(store)
        let faults = HostIOFaults(), session = URLSessionConfiguration.ephemeral
        session.protocolClasses = [DropboxAutomaticProtocol.self]
        faults.httpConfiguration = session
        faults.secretService = "mindwtr.native-keychain.fixture." + UUID().uuidString.lowercased()
        faults.secretStatus = { operation, _ in operation == "get" ? errSecItemNotFound : errSecSuccess }
        let binding = NativeDropboxAuthorizationBinding(configuration: try NativeDropboxConfiguration(clientID: "SyntheticPublic123", redirectURI: "mindwtr-native-dev://redirect"),
            isCurrent: { store.isCurrent }, authorize: { _ in
                XCTFail("Automatic sync must never authorize or present a browser"); throw HostFailure("Unexpected browser")
            }, cancel: { _ in })
        let host = CoreHost(databaseURL: root.appendingPathComponent("core.sqlite"), bundleURL: bundle, faults: faults,
            deviceStorage: (containerURL: container, bundleIdentifier: namespace), dropboxAuthorization: binding)
        addTeardownBlock { await host.close() }
        _ = try await host.start()
        try await capture(host, "Synthetic Dropbox automatic row")

        let startup = try object(await host.foregroundSync(command: "syncStored", requestJSON: "{}"))
        XCTAssertEqual(try json(startup), try json(["ok": true, "value": ["success": true, "skipped": false]]))
        XCTAssertTrue(store.text("/data.json")?.contains("Synthetic Dropbox automatic row") == true, "Startup uploads the local row like RN")
        XCTAssertGreaterThan(store.observed.uploads, 0)
        let pending = try await host.syncChangeObservation().pending
        XCTAssertFalse(pending)

        try await capture(host, "Synthetic Dropbox leave row")
        store.setCurrent(false)
        let uploads = store.observed.uploads
        let leave = try object(await host.foregroundSync(command: "syncLeave", requestJSON: "{}"))
        XCTAssertEqual(leave["ok"] as? Bool, false, "A leave without the Dropbox foreground owner is a quiet refusal, never a host failure")
        XCTAssertEqual(store.observed.uploads, uploads)
        store.setCurrent(true)
        try await Task.sleep(nanoseconds: 6_000_000_000)
        let change = try object(await host.foregroundSync(command: "syncChange", requestJSON: "{}"))
        XCTAssertEqual(try json(change), try json(["ok": true, "value": ["success": true, "skipped": false]]))
        XCTAssertTrue(store.text("/data.json")?.contains("Synthetic Dropbox leave row") == true)
        XCTAssertEqual(store.observed.unexpected, [])
        let log = try String(contentsOf: root.appendingPathComponent("logs/mindwtr.log"), encoding: .utf8)
        XCTAssertTrue(log.contains("v1.4.0/ios-dropbox-auto-sync"))
        await host.close()
    }
}
