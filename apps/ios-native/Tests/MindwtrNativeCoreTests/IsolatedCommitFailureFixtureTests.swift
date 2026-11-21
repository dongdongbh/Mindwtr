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
}
