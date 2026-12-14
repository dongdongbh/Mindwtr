import Foundation
import XCTest
@testable import MindwtrNativeCore

final class NativeSiriReminderHostTests: XCTestCase {
    private var root: URL!, bundle: URL!, container: URL!
    private let namespace = "tech.dongdongbh.mindwtr.native-siri-reminder-tests"
    private var database: URL { root.appendingPathComponent("core.sqlite") }
    private let id = "ABCDEF00-0000-4000-8000-000000000001"

    override func setUpWithError() throws {
        guard let path = ProcessInfo.processInfo.environment["MINDWTR_CORE_BUNDLE"] else { throw XCTSkip("Build production bundle") }
        bundle = URL(fileURLWithPath: path)
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        root = support.appendingPathComponent("NativeSiriReminderTests/" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        root = root.resolvingSymlinksInPath()
        container = root.appendingPathComponent("container", isDirectory: true)
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { if let root { try FileManager.default.removeItem(at: root) } }

    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }
    private func object(_ raw: String) throws -> [String: Any] {
        try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: Any])
    }
    private func host() -> CoreHost {
        let core = CoreHost(databaseURL: database, bundleURL: bundle, deviceStorage: (containerURL: container, bundleIdentifier: namespace))
        addTeardownBlock { await core.close() }; return core
    }
    private func count(_ table: String) throws -> Int? {
        let db = try SQLiteBridge(url: database); defer { db.close() }
        let rows = try NativeJSON.jsonObject(with: Data(db.execute("SELECT count(*) AS n FROM " + table, parametersJSON: "[]").utf8)) as? [[String: Any]]
        return rows?.first?["n"] as? Int
    }
    private func request(replayOnly: Bool, fields: [String: Any] = ["title": "Call Lee", "dueDate": "2030-02-28"],
                         now: Double = Date().timeIntervalSince1970 * 1_000) throws -> String {
        return try json(["version": 1, "id": id, "operation": "create", "createdAt": now, "expiresAt": now + 12_000,
                         "fields": fields, "clearFields": [String](), "replayOnly": replayOnly])
    }

    func testReminderCreatesOneInboxTaskAndAColdReplayAnswersFromItsReceipt() async throws {
        let queued = Date().timeIntervalSince1970 * 1_000
        let first = host(); _ = try await first.start()
        let created = try object(await first.applySiriReminder(requestJSON: request(replayOnly: false, now: queued), claimsJSON: json([id])))
        XCTAssertEqual(created["outcome"] as? String, "persisted")
        let task = try object(XCTUnwrap(created["task"] as? String))
        XCTAssertEqual(task["id"] as? String, id.lowercased())
        XCTAssertEqual(task["dueDate"] as? String, "2030-02-28")
        let snapshot = try object(await first.siriReminderSnapshot(preferredID: id.lowercased()))
        XCTAssertEqual(((snapshot["items"] as? [[String: Any]])?.first)?["id"] as? String, id.lowercased())
        await first.close()
        XCTAssertEqual(try count("tasks"), 1)
        XCTAssertEqual(try count("siri_reminder_receipts"), 1)

        let cold = host(); _ = try await cold.start()
        let replayed = try object(await cold.applySiriReminder(requestJSON: request(replayOnly: true, now: queued), claimsJSON: json([id])))
        XCTAssertEqual(replayed["outcome"] as? String, "persisted")
        XCTAssertEqual(replayed["task"] as? String, created["task"] as? String)
        let changed = try object(await cold.applySiriReminder(
            requestJSON: request(replayOnly: true, fields: ["title": "Call Kim"], now: queued), claimsJSON: json([id])))
        XCTAssertEqual(changed["outcome"] as? String, "rejected")
        XCTAssertEqual(changed["reason"] as? String, "invalid")
        let retimed = try object(await cold.applySiriReminder(
            requestJSON: request(replayOnly: true, now: queued + 1_000), claimsJSON: json([id])))
        XCTAssertEqual(retimed["outcome"] as? String, "rejected")
        XCTAssertEqual(retimed["reason"] as? String, "invalid")
        await cold.close()
        XCTAssertEqual(try count("tasks"), 1)
    }

    func testUnsupportedFieldsAndUnclaimedRequestsWriteNothing() async throws {
        let core = host(); _ = try await core.start()
        let unsupported = try object(await core.applySiriReminder(
            requestJSON: request(replayOnly: false, fields: ["title": "Call Lee", "tags": ["a"]]), claimsJSON: json([id])))
        XCTAssertEqual(unsupported["outcome"] as? String, "rejected")
        XCTAssertEqual(unsupported["reason"] as? String, "unsupported")
        do {
            _ = try await core.applySiriReminder(requestJSON: request(replayOnly: false),
                                                 claimsJSON: json(["ABCDEF00-0000-4000-8000-000000000002"]))
            XCTFail("An unclaimed request was applied")
        } catch {}
        await core.close()
        XCTAssertEqual(try count("tasks"), 0)
    }

    func testProjectRepeatReadsTheSharedMenuReadAndSavesThroughTheIOSWrite() async throws {
        let bootstrap = host(); _ = try await bootstrap.start(); await bootstrap.close()
        do {
            let sql = try SQLiteBridge(url: database), at = "2026-10-08T00:00:00.000Z"
            defer { sql.close() }
            _ = try sql.execute("INSERT INTO projects(id,title,status,color,orderNum,tagIds,isSequential,isFocused,createdAt,updatedAt,rev,revBy) VALUES ('repeat-project','Quarterly taxes','active','#123456',1,'[]',0,0,?,?,1,'fixture')", parametersJSON: json([at, at]))
        }
        let core = host(); _ = try await core.start()
        func options() async throws -> [String: Any] {
            try object(await core.call("menuRead", argumentsJSON: json(["projectRepeatOptions", json(["projectId": "repeat-project"])])))
        }
        let first = try await options()
        XCTAssertEqual(Set(first.keys), Set(["count", "unit", "units", "maxCount", "canEdit"]))
        XCTAssertEqual(first["units"] as? [String], ["day", "week", "month", "year"])
        let saved = try object(await core.call("iosProjectRepeatWrite", argumentsJSON: json([json([
            "requestId": UUID().uuidString.lowercased(), "projectId": "repeat-project", "count": 2, "unit": "week"])])))
        XCTAssertEqual(saved["outcome"] as? String, "saved")
        let repeating = try await options()
        XCTAssertEqual(repeating["count"] as? Int, 2)
        XCTAssertEqual(repeating["unit"] as? String, "week")
        await core.close()
        XCTAssertEqual(try count("projects"), 1)
    }

    func testMarkdownReferenceSuggestionsPassTheHostAllowlistAndExcludeTheEditedTask() async throws {
        let core = host(); _ = try await core.start()
        _ = try await core.applySiriReminder(requestJSON: request(replayOnly: false), claimsJSON: json([id]))
        let reply = try object(await core.call("menuRead", argumentsJSON: json(["markdownReferences",
            json(["value": "See [[Call", "start": 10, "end": 10])])))
        XCTAssertEqual(reply["start"] as? Int, 4)
        let suggestions = try XCTUnwrap(reply["suggestions"] as? [[String: Any]])
        XCTAssertEqual(suggestions.first?["title"] as? String, "Call Lee")
        XCTAssertFalse((suggestions.first?["token"] as? String ?? "").isEmpty)
        let own = try object(await core.call("menuRead", argumentsJSON: json(["markdownReferences",
            json(["value": "See [[Call", "start": 10, "end": 10, "taskId": id.lowercased()])])))
        XCTAssertEqual((own["suggestions"] as? [[String: Any]])?.count, 0)
        await core.close()
    }

    func testPastedHTMLPassesTheHostAllowlistAndConvertsThroughCore() async throws {
        let core = host(); _ = try await core.start()
        let html = #"<p>Read <a href="https://example.com/docs">the docs</a></p><p><img src="https://example.com/pic.png" alt="Chart"></p>"#
        let reply = try object(await core.call("menuRead", argumentsJSON: json(["htmlPaste", json(["html": html])])))
        XCTAssertEqual(reply["markdown"] as? String, "Read [the docs](https://example.com/docs)\n\n[Chart](https://example.com/pic.png)")
        let plain = try object(await core.call("menuRead", argumentsJSON: json(["htmlPaste", json(["html": "<span>words</span>"])])))
        XCTAssertTrue(plain["markdown"] is NSNull)
        do {
            _ = try await core.call("menuRead", argumentsJSON: json(["htmlPaste", json(["html": html, "extra": true])]))
            XCTFail("An unknown field is refused")
        } catch {}
        await core.close()
    }

    func testRepeatingProjectCompletesThroughTheJournaledLifecycleWriteAndStartsOneNextRun() async throws {
        let at = "2026-10-08T00:00:00.000Z"
        let bootstrap = host(); _ = try await bootstrap.start(); await bootstrap.close()
        do {
            let sql = try SQLiteBridge(url: database)
            defer { sql.close() }
            _ = try sql.execute("INSERT INTO projects(id,title,status,color,orderNum,tagIds,isSequential,isFocused,createdAt,updatedAt,rev,revBy,repeatAfterCount,repeatAfterUnit) VALUES ('repeat-project','Quarterly taxes','active','#123456',1,'[]',0,0,?,?,1,'fixture',2,'week')", parametersJSON: json([at, at]))
        }
        let core = host(); _ = try await core.start()
        let request = try json(["requestId": UUID().uuidString.lowercased(), "projectId": "repeat-project",
                                "projectRevision": "1:fixture:" + at, "action": "complete"])
        let completed = try object(await core.call("projectLifecycleWrite", argumentsJSON: json([request])))
        XCTAssertEqual(completed["status"] as? String, "archived")
        await core.close()
        let db = try SQLiteBridge(url: database); defer { db.close() }
        let rows = try XCTUnwrap(NativeJSON.jsonObject(with: Data(db.execute(
            "SELECT id,status,repeatAfterCount,repeatAfterUnit FROM projects WHERE title='Quarterly taxes' ORDER BY status", parametersJSON: "[]").utf8)) as? [[String: Any]])
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows.map { $0["status"] as? String }, ["active", "archived"])
        XCTAssertEqual(rows.first?["repeatAfterCount"] as? Int, 2)
        XCTAssertEqual(rows.first?["repeatAfterUnit"] as? String, "week")
    }

    func testMalformedJournalsForTheNativeWritesAreRefusedBeforeTheCaptureCheck() async throws {
        let journal = database.appendingPathExtension("pending.json")
        for method in ["iosSiriReminderApply", "iosProjectRepeatWrite"] {
            let bootstrap = host(); _ = try await bootstrap.start(); await bootstrap.close()
            try Data(json(["version": 2, "method": method, "argumentsJSON": "[\"x\",\"y\",\"z\"]"]).utf8).write(to: journal)
            let core = host()
            do {
                _ = try await core.start()
                XCTFail("A malformed \(method) journal was accepted")
            } catch {
                XCTAssertFalse(error.localizedDescription.contains("capture journal"), "\(method): \(error.localizedDescription)")
            }
            await core.close()
            try? FileManager.default.removeItem(at: journal)
        }
    }
}
