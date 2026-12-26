#if os(iOS)
import XCTest
@testable import MindwtrWatchPayloadValidation

final class MindwtrWatchRestartTests: XCTestCase {
    private let receiver = MindwtrWatchConnectivityReceiver.shared
    private var id: String!, documents: URL!

    override func setUpWithError() throws {
        id = UUID().uuidString.lowercased()
        documents = try XCTUnwrap(FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        try write(try MindwtrCanonicalWave.header(dataByteCount: 32) + Data(repeating: 0, count: 32), to: wave)
        try write(json([
            "protocolVersion": 1, "id": id!, "createdAt": "2026-12-25T00:00:00.000Z", "source": "apple-watch",
            "kind": "audio", "audioPath": wave.absoluteString,
        ]), to: source)
        try write(json(["receiptVersion": 1, "id": id!, "kind": "audio", "state": "published"]), to: file("watch-receipts"))
    }

    override func tearDownWithError() throws {
        for url in [wave, source, file("watch-receipts"), admission, cleanup] where FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    func testRecordingThatWaitsForItsTranscriptionIsReadAndRetiredAfterARestart() async throws {
        _ = try await receiver.pendingAudio(for: command())
        try editRecord(admission) { $0["device"] = -7 }

        let retried = try await receiver.pendingAudio(for: command())
        try receiver.validatePendingAudio(retried)
        let savedBeforeRestart = try await receiver.retirePendingAudio(for: command())
        XCTAssertTrue(savedBeforeRestart)

        for url in [source, wave, admission, cleanup] { XCTAssertFalse(FileManager.default.fileExists(atPath: url.path)) }
    }

    func testRecordingReadInOneRunIsNotReportedAsSavedBeforeARestart() async throws {
        _ = try await receiver.pendingAudio(for: command())
        let savedBeforeRestart = try await receiver.retirePendingAudio(for: command())
        XCTAssertFalse(savedBeforeRestart)
    }

    func testRecordingWhoseChangeTimeIOSWritesLateIsReadAndRetired() async throws {
        _ = try await receiver.pendingAudio(for: command())
        for url in [wave, source, file("watch-receipts")] { touchChangeTime(url) }

        let retried = try await receiver.pendingAudio(for: command())
        touchChangeTime(wave)
        try receiver.validatePendingAudio(retried)
        try await receiver.retirePendingAudio(for: command())

        for url in [source, wave, admission, cleanup] { XCTAssertFalse(FileManager.default.fileExists(atPath: url.path)) }
    }

    func testAnotherModificationTimeIsStillRefused() async throws {
        _ = try await receiver.pendingAudio(for: command())
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1)], ofItemAtPath: wave.path)
        await refused("modification time") { _ = try await self.receiver.pendingAudio(for: self.command()) }
        await refused("modification time") { try await self.receiver.retirePendingAudio(for: self.command()) }
        for url in [source, wave, admission] { XCTAssertTrue(FileManager.default.fileExists(atPath: url.path)) }
    }

    func testCleanupThatARestartInterruptedFinishes() async throws {
        _ = try await receiver.pendingAudio(for: command())
        try editRecord(admission) { $0["device"] = -7 }
        try FileManager.default.copyItem(at: admission, to: preparedDirectory("watch-audio-cleanup").appendingPathComponent(id + ".json"))

        try await receiver.retirePendingAudio(for: command())

        for url in [source, wave, admission, cleanup] { XCTAssertFalse(FileManager.default.fileExists(atPath: url.path)) }
    }

    func testAnotherInodeSizeOrHashIsStillRefusedAfterARestart() async throws {
        _ = try await receiver.pendingAudio(for: command())
        let saved = try Data(contentsOf: admission)
        for field in ["inode", "size", "digest", "directoryInode"] {
            try saved.write(to: admission)
            try editRecord(admission) {
                $0["device"] = -7
                if $0[field] != nil { $0[field] = field == "digest" ? String(repeating: "0", count: 64) : 1 }
            }
            await refused(field) { _ = try await self.receiver.pendingAudio(for: self.command()) }
            await refused(field) { try await self.receiver.retirePendingAudio(for: self.command()) }
            for url in [source, wave, admission] { XCTAssertTrue(FileManager.default.fileExists(atPath: url.path), field) }
        }
    }

    private var wave: URL { documents.appendingPathComponent("watch-audio/" + id + ".wav") }
    private var source: URL { file("pending-captures") }
    private var admission: URL { file("watch-audio-admissions") }
    private var cleanup: URL { file("watch-audio-cleanup") }
    private func file(_ directory: String) -> URL { documents.appendingPathComponent(directory + "/" + id + ".json") }

    private func command() throws -> MindwtrWatchPendingCommand {
        try .read(directory: source.deletingLastPathComponent(), name: source.lastPathComponent)
    }

    private func touchChangeTime(_ url: URL) {
        var before = stat(), after = stat()
        XCTAssertEqual(lstat(url.path, &before), 0)
        XCTAssertEqual(chmod(url.path, before.st_mode & 0o7777), 0)
        XCTAssertEqual(lstat(url.path, &after), 0)
        XCTAssertFalse(before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec && before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec)
    }

    private func refused(_ field: String, _ body: () async throws -> Void) async {
        do { try await body(); XCTFail("accepted another " + field) } catch {}
    }

    private func json(_ value: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: value) }

    private func preparedDirectory(_ name: String) throws -> URL {
        let url = documents.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func write(_ data: Data, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
    }

    private func editRecord(_ url: URL, _ change: (inout [String: Any]) -> Void) throws {
        var record = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        for name in ["source", "receipt", "wave"] {
            var proof = try XCTUnwrap(record[name] as? [String: Any])
            var generation = try XCTUnwrap(proof["generation"] as? [String: Any])
            change(&generation)
            change(&proof)
            proof["directoryDevice"] = generation["device"]
            proof.removeValue(forKey: "device")
            proof["generation"] = generation
            record[name] = proof
        }
        try json(record).write(to: url)
    }
}
#endif
