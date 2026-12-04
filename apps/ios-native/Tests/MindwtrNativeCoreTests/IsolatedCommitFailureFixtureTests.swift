import XCTest
@testable import MindwtrNativeCore

final class IsolatedCommitFailureFixtureTests: XCTestCase {
    private var root: URL!
    private var bundle: URL!

    override func setUpWithError() throws {
        guard let path = ProcessInfo.processInfo.environment["MINDWTR_CORE_BUNDLE"] else { throw XCTSkip("Actual core-host.js bundle required") }
        #if os(macOS)
        let base = FileManager.default.homeDirectoryForCurrentUser
        #else
        let base = try XCTUnwrap(FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first)
        #endif
        root = base.appendingPathComponent(".mindwtr-native-tests/" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        bundle = URL(fileURLWithPath: path)
    }
    override func tearDownWithError() throws { if let root { try FileManager.default.removeItem(at: root) } }

    private func started(_ database: URL, _ faults: HostIOFaults) async throws -> CoreHost {
        try FileManager.default.createDirectory(at: database.deletingLastPathComponent(), withIntermediateDirectories: true)
        let core = CoreHost(databaseURL: database, bundleURL: bundle, faults: faults)
        addTeardownBlock { await core.close() }
        _ = try await core.start()
        return core
    }

    func testCommitFailureFixtureDoesNothingOutsideAnIsolatedLibrary() async throws {
        let faults = HostIOFaults()
        let ordinary = try await started(root.appendingPathComponent("mindwtr.sqlite"), faults)
        do { try await ordinary.configureIsolatedCommitFailure(methods: ["boardCommit"], count: 1); XCTFail("Expected refusal") } catch {}
        XCTAssertNil(faults.beforeSQL)

        let isolatedFaults = HostIOFaults()
        let isolated = try await started(root.appendingPathComponent("NativeUITests/" + UUID().uuidString.lowercased() + "/mindwtr.sqlite"), isolatedFaults)
        do { try await isolated.configureIsolatedCommitFailure(methods: ["boardComit"], count: 1); XCTFail("Expected refusal") } catch {}
        XCTAssertNil(isolatedFaults.beforeSQL)
        try await isolated.configureIsolatedCommitFailure(methods: ["boardCommit"], count: 1)
        XCTAssertNotNil(isolatedFaults.beforeSQL)
    }

    func testCommitFailureFixtureArmsAJournaledUndoCommitAndRefusesATypo() async throws {
        let faults = HostIOFaults()
        let isolated = try await started(root.appendingPathComponent("NativeUITests/" + UUID().uuidString.lowercased() + "/mindwtr.sqlite"), faults)
        do { try await isolated.configureIsolatedCommitFailure(methods: ["taskDeleteUndoComit"], count: 1); XCTFail("Expected refusal") } catch {}
        XCTAssertNil(faults.beforeSQL)
        try await isolated.configureIsolatedCommitFailure(methods: ["taskDeleteUndoCommit"], count: 3)
        XCTAssertNotNil(faults.beforeSQL)
    }

    private func json(_ object: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
    }

    private func armedSomedayWrite(count: Int) async throws -> (core: CoreHost, database: URL, payload: String) {
        let database = root.appendingPathComponent("NativeUITests/" + UUID().uuidString.lowercased() + "/mindwtr.sqlite")
        let core = try await started(database, HostIOFaults())
        let reply = try await core.call("somedaySectionCreateOptions", argumentsJSON: json(["{}"]))
        let options = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any])
        let payload = try json([json(["requestId": UUID().uuidString.lowercased(), "title": "Later",
                                      "expected": XCTUnwrap(options["expected"])])])
        try await core.configureIsolatedCommitFailure(methods: ["somedaySectionCreateWrite"], count: count)
        return (core, database, payload)
    }

    private func expectFixtureFailure(_ work: () async throws -> Any?) async {
        do { _ = try await work(); XCTFail("Expected the armed COMMIT failure") }
        catch { XCTAssertTrue(error.localizedDescription.contains("SAVE_FAILED"), error.localizedDescription) }
    }

    func testCommitFailureFixtureFailsEachArmedAttemptOfARealWriteThenRetrySaves() async throws {
        let (core, database, payload) = try await armedSomedayWrite(count: 2)
        let journal = database.appendingPathExtension("pending.json")
        await expectFixtureFailure { try await core.call("somedaySectionCreateWrite", argumentsJSON: payload) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: journal.path))
        await expectFixtureFailure { try await core.retryPending() }
        XCTAssertTrue(FileManager.default.fileExists(atPath: journal.path))
        let saved = try await core.retryPending()
        XCTAssertNotNil(saved)
        XCTAssertFalse(FileManager.default.fileExists(atPath: journal.path))
    }

    func testCommitFailureFixtureLeavesAJournalThatAColdStartRecovers() async throws {
        let (core, database, payload) = try await armedSomedayWrite(count: 1)
        let journal = database.appendingPathExtension("pending.json")
        await expectFixtureFailure { try await core.call("somedaySectionCreateWrite", argumentsJSON: payload) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: journal.path))
        await core.close()
        let replay = CoreHost(databaseURL: database, bundleURL: bundle, faults: HostIOFaults())
        addTeardownBlock { await replay.close() }
        let startup = try await replay.start()
        let window = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(startup.utf8)) as? [String: Any])
        XCTAssertEqual((window["recovery"] as? [String: Any])?["method"] as? String, "somedaySectionCreateWrite")
        XCTAssertFalse(FileManager.default.fileExists(atPath: journal.path))
    }
}
