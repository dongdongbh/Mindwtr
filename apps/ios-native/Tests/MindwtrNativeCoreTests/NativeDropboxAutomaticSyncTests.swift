import Darwin
import Foundation
import Security
import XCTest
@testable import MindwtrNativeCore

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

    func testStoredDropboxSyncsAutomaticallyOnStartupAndOnLeaveButNotWithoutADropboxOwner() async throws {
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json(["@mindwtr_sync_backend": "cloud", "@mindwtr_cloud_provider": "dropbox",
            "@mindwtr_dropbox_tokens": try json(["accessToken": "expired-synthetic", "refreshToken": "controlled-refresh", "expiresAt": 0])]).utf8).write(to: manifest)
        let store = NativeDropboxFixtureServer()
        NativeDropboxFixtureProtocol.install(store)
        let faults = HostIOFaults(), session = URLSessionConfiguration.ephemeral
        session.protocolClasses = [NativeDropboxFixtureProtocol.self]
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
        XCTAssertEqual(leave["ok"] as? Bool, false, "A leave without a Dropbox owner is a quiet refusal, never a host failure")
        XCTAssertEqual(store.observed.uploads, uploads)
        store.setCurrent(true)
        try await Task.sleep(nanoseconds: 6_000_000_000)
        let owned = try object(await host.foregroundSync(command: "syncLeave", requestJSON: "{}"))
        XCTAssertEqual((owned["value"] as? [String: Any])?["success"] as? Bool, true, "The app owns Dropbox when you leave it, so the change goes out")
        XCTAssertTrue(store.text("/data.json")?.contains("Synthetic Dropbox leave row") == true)
        try await capture(host, "Synthetic Dropbox change row")
        try await Task.sleep(nanoseconds: 6_000_000_000)
        let change = try object(await host.foregroundSync(command: "syncChange", requestJSON: "{}"))
        XCTAssertEqual(try json(change), try json(["ok": true, "value": ["success": true, "skipped": false]]))
        XCTAssertTrue(store.text("/data.json")?.contains("Synthetic Dropbox change row") == true)
        XCTAssertEqual(store.observed.unexpected, [])
        let log = try String(contentsOf: root.appendingPathComponent("logs/mindwtr.log"), encoding: .utf8)
        XCTAssertTrue(log.contains("v1.4.0/ios-dropbox-auto-sync"))
        await host.close()
    }
    func testArchiveRetentionNeverNeedsTheDropboxForegroundOwner() async throws {
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json(["@mindwtr_sync_backend": "cloud", "@mindwtr_cloud_provider": "dropbox",
            "@mindwtr_dropbox_tokens": try json(["accessToken": "expired-synthetic", "refreshToken": "controlled-refresh", "expiresAt": 0])]).utf8).write(to: manifest)
        let store = NativeDropboxFixtureServer()
        NativeDropboxFixtureProtocol.install(store)
        let faults = HostIOFaults(), session = URLSessionConfiguration.ephemeral
        session.protocolClasses = [NativeDropboxFixtureProtocol.self]
        faults.httpConfiguration = session
        faults.secretService = "mindwtr.native-keychain.fixture." + UUID().uuidString.lowercased()
        faults.secretStatus = { operation, _ in operation == "get" ? errSecItemNotFound : errSecSuccess }
        let binding = NativeDropboxAuthorizationBinding(configuration: try NativeDropboxConfiguration(clientID: "SyntheticPublic123", redirectURI: "mindwtr-native-dev://redirect"),
            isCurrent: { store.isCurrent }, authorize: { _ in
                XCTFail("Archive retention must never authorize"); throw HostFailure("Unexpected browser")
            }, cancel: { _ in })
        let host = CoreHost(databaseURL: root.appendingPathComponent("core.sqlite"), bundleURL: bundle, faults: faults,
            deviceStorage: (containerURL: container, bundleIdentifier: namespace), dropboxAuthorization: binding)
        addTeardownBlock { await host.close() }
        _ = try await host.start()
        store.setCurrent(false)
        let retention = try object(await host.foregroundSync(command: "archiveRetention", requestJSON: #"{"editorOpen":false}"#))
        XCTAssertEqual(retention["ok"] as? Bool, true, "Archive retention is local and never waits for the Dropbox owner")
        XCTAssertEqual(store.observed.uploads, 0)
        XCTAssertEqual(store.observed.unexpected, [])
        await host.close()
    }

    private func syncSettings(_ host: CoreHost, _ command: String, _ input: [String: Any] = [:]) async throws -> [String: Any] {
        try object(await host.foregroundSync(command: command, requestJSON: try json(input)))
    }

    private func selectedBackend(_ reply: [String: Any]) -> [String] {
        let options = ((reply["value"] as? [String: Any])?["backend"] as? [String: Any])?["options"] as? [[String: Any]] ?? []
        return options.filter { $0["selected"] as? Bool == true }.compactMap { $0["option"] as? String }
    }

    func testConnectedDropboxStaysTheSavedBackendAfterLeavingSyncAndAfterARestart() async throws {
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json(["@mindwtr_sync_backend": "off"]).utf8).write(to: manifest)
        let store = NativeDropboxFixtureServer()
        NativeDropboxFixtureProtocol.install(store)
        let faults = HostIOFaults(), session = URLSessionConfiguration.ephemeral
        session.protocolClasses = [NativeDropboxFixtureProtocol.self]
        faults.httpConfiguration = session
        faults.secretService = "mindwtr.native-keychain.fixture." + UUID().uuidString.lowercased()
        faults.secretStatus = { operation, _ in operation == "get" ? errSecItemNotFound : errSecSuccess }
        let configuration = try NativeDropboxConfiguration(clientID: "SyntheticPublic123", redirectURI: "mindwtr-native-dev://redirect")
        let binding = NativeDropboxAuthorizationBinding(configuration: configuration, isCurrent: { store.isCurrent }, authorize: { requestID in
            NativeDropboxAuthorizationGrant(requestID: requestID, clientID: configuration.clientID, redirectURI: configuration.redirectURI,
                code: "synthetic-code", codeVerifier: String(repeating: "v", count: 43))
        }, cancel: { _ in })
        let makeHost = { CoreHost(databaseURL: self.root.appendingPathComponent("core.sqlite"), bundleURL: self.bundle, faults: faults,
            deviceStorage: (containerURL: self.container, bundleIdentifier: self.namespace), dropboxAuthorization: binding) }
        let host = makeHost()
        addTeardownBlock { await host.close() }
        _ = try await host.start()
        try await capture(host, "Synthetic Dropbox connect row")

        let opened = try await syncSettings(host, "openSyncSettings")
        XCTAssertEqual(opened["ok"] as? Bool, true, "\(opened)")
        let selected = try await syncSettings(host, "selectSyncBackend", ["requestId": UUID().uuidString.lowercased(), "option": "dropbox"])
        XCTAssertEqual(selected["ok"] as? Bool, true, "\(selected)")
        let connected = try await syncSettings(host, "connectDropbox", ["requestId": UUID().uuidString.lowercased()])
        XCTAssertEqual(connected["ok"] as? Bool, true, "\(connected)")
        let shown = try await syncSettings(host, "syncSettings", ["draft": [String: Any]()])
        XCTAssertEqual(selectedBackend(shown), ["dropbox"], "\(shown)")
        XCTAssertEqual(((shown["value"] as? [String: Any])?["panel"] as? [String: Any])?["connected"] as? Bool, true, "\(shown)")
        XCTAssertTrue(store.text("/data.json")?.contains("Synthetic Dropbox connect row") == true, "Connect runs the first sync like RN")
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? [String: Any])
        XCTAssertEqual(saved["@mindwtr_sync_backend"] as? String, "cloud")
        XCTAssertEqual(saved["@mindwtr_cloud_provider"] as? String, "dropbox")

        let closed = try await syncSettings(host, "closeSyncSettings")
        XCTAssertEqual(closed["ok"] as? Bool, true, "\(closed)")
        store.setCurrent(false)
        _ = try? await host.foregroundSync(command: "syncLeave", requestJSON: "{}")
        store.setCurrent(true)
        let reopened = try await syncSettings(host, "openSyncSettings")
        XCTAssertEqual(selectedBackend(reopened), ["dropbox"], "Reopening Settings › Sync keeps Dropbox: \(reopened)")
        _ = try await syncSettings(host, "closeSyncSettings")
        await host.close()

        let restarted = makeHost()
        addTeardownBlock { await restarted.close() }
        _ = try await restarted.start()
        let cold = try await syncSettings(restarted, "openSyncSettings")
        XCTAssertEqual(selectedBackend(cold), ["dropbox"], "A restart keeps Dropbox: \(cold)")
        XCTAssertEqual(((cold["value"] as? [String: Any])?["panel"] as? [String: Any])?["connected"] as? Bool, true, "\(cold)")
        XCTAssertEqual(store.observed.unexpected, [])
        await restarted.close()
    }
}
