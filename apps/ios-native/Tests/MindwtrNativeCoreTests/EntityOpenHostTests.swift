import Darwin
import Foundation
import UserNotifications
import XCTest
@testable import MindwtrNativeCore

final class EntityOpenHostTests: XCTestCase {
    private var root: URL!, bundle: URL!
    private var database: URL { root.appendingPathComponent("core.sqlite") }
    private let at = "2026-10-09T00:00:00.000Z"
    private let taskID = "opaque task/漢+😀", projectID = "opaque project:漢/+"

    override func setUpWithError() throws {
        guard let path = ProcessInfo.processInfo.environment["MINDWTR_CORE_BUNDLE"],
              FileManager.default.isReadableFile(atPath: path) else { throw XCTSkip("Build production core-host.js") }
        bundle = URL(fileURLWithPath: path)
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let directory = base.appendingPathComponent("EntityOpenHostTests/" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        guard let physical = Darwin.realpath(directory.path, nil) else { throw CocoaError(.fileReadUnknown) }
        defer { free(physical) }
        root = URL(fileURLWithPath: String(cString: physical), isDirectory: true)
    }
    override func tearDownWithError() throws { if let root { try FileManager.default.removeItem(at: root) } }
    private func host() -> CoreHost {
        let value = CoreHost(databaseURL: database, bundleURL: bundle)
        addTeardownBlock { await value.close() }
        return value
    }
    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }
    private func link(_ query: String) -> String { "mindwtr-native-dev://open?" + query }
    private func encoded(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    }
    private func route(_ core: CoreHost, _ url: String) async throws -> [String: String] {
        let raw = try await core.call("iosEntityOpen", argumentsJSON: json([url]))
        return try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: String])
    }
    private func seed() async throws {
        let bootstrap = host(); _ = try await bootstrap.start(); await bootstrap.close()
        let sql = try SQLiteBridge(url: database); defer { sql.close() }
        for (id, status, deleted) in [(taskID, "inbox", false), ("reference-task", "reference", false),
                                      ("deleted-task", "next", true), (String(repeating: "😀", count: 250), "inbox", false),
                                      (String(repeating: "😀", count: 250) + "x", "inbox", false)] {
            _ = try sql.execute("INSERT INTO tasks(id,title,status,contexts,tags,description,createdAt,updatedAt,deletedAt,rev,revBy,isFocusedToday,pushCount,showFutureRecurrence,suppressMindwtrReminders) VALUES (?,'PRIVATE_TASK',?,'[]','[]','PRIVATE_NOTES',?,?,?,3,'fixture',0,0,0,0)",
                                parametersJSON: json([id, status, at, at, deleted ? at as Any : NSNull()]))
        }
        for (id, status, deleted) in [(projectID, "active", false), ("archived-project", "archived", false),
                                      ("deleted-project", "active", true), (String(repeating: "p", count: 500), "active", false),
                                      (String(repeating: "p", count: 501), "active", false)] {
            _ = try sql.execute("INSERT INTO projects(id,title,status,color,orderNum,tagIds,isSequential,isFocused,supportNotes,createdAt,updatedAt,deletedAt,rev,revBy) VALUES (?,'PRIVATE_PROJECT',?,'#123456',0,'[]',0,0,'PRIVATE_PROJECT_NOTES',?,?,?,4,'fixture')",
                                parametersJSON: json([id, status, at, at, deleted ? at as Any : NSNull()]))
        }
        let stored = try XCTUnwrap(NativeJSON.jsonObject(with: Data(sql.execute("SELECT data FROM settings WHERE id=1", parametersJSON: "[]").utf8)) as? [[String: Any]])
        var settings = try XCTUnwrap(NativeJSON.jsonObject(with: Data(XCTUnwrap(stored.first?["data"] as? String).utf8)) as? [String: Any])
        settings["savedFilters"] = [
            ["id": "calls", "name": "Calls", "view": "contexts", "criteria": [String: Any](), "createdAt": at, "updatedAt": at],
            ["id": "focus-only", "name": "Focus only", "view": "focus", "criteria": [String: Any](), "createdAt": at, "updatedAt": at],
            ["id": "next-only", "name": "Next only", "view": "next", "criteria": [String: Any](), "createdAt": at, "updatedAt": at],
        ] as [[String: Any]]
        _ = try sql.execute("UPDATE settings SET data=? WHERE id=1", parametersJSON: json([json(settings)]))
    }
    private func rows() throws -> [String: String] {
        let sql = try SQLiteBridge(url: database); defer { sql.close() }
        var result: [String: String] = [:]
        for table in ["tasks", "projects", "settings", "native_request_receipts"] {
            let raw = try sql.execute("SELECT * FROM " + table + " ORDER BY rowid", parametersJSON: "[]")
            result[table] = try json(NativeJSON.jsonObject(with: Data(raw.utf8)))
        }
        return result
    }

    func testActualEntityLookupUsesSharedPrecedenceAndWritesNoDomainRows() async throws {
        try await seed()
        let core = host(); _ = try await core.start()
        let before = try rows()
        let cases: [(String, [String: String])] = [
            (link("task=" + encoded(taskID)), ["type": "task", "taskId": taskID]),
            (link("project=" + encoded(projectID)), ["type": "project", "projectId": projectID]),
            ("MINDWTR-NATIVE-DEV:///OPEN?task=" + encoded(taskID), ["type": "task", "taskId": taskID]),
            (link("task=reference-task"), ["type": "task", "taskId": "reference-task"]),
            (link("project=archived-project"), ["type": "project", "projectId": "archived-project"]),
            (link("project=" + encoded(projectID) + "&task=" + encoded(taskID)), ["type": "task", "taskId": taskID]),
            (link("task=" + encoded(taskID) + "&task=missing"), ["type": "task", "taskId": taskID]),
            (link("task=&task=" + encoded(taskID) + "&project=" + encoded(projectID)), ["type": "project", "projectId": projectID]),
            (link("task=%20" + encoded(taskID) + "%20"), ["type": "task", "taskId": taskID]),
            (link("task=" + encoded(taskID) + "&library=other&mode=rehearsal"), ["type": "task", "taskId": taskID]),
            (link("task=missing&project=" + encoded(projectID)), ["type": "inbox"]),
            (link("task=missing"), ["type": "inbox"]), (link("project=missing"), ["type": "inbox"]),
            (link("task=deleted-task"), ["type": "inbox"]), (link("project=deleted-project"), ["type": "inbox"]),
            (link("task=%20&project="), ["type": "inbox"]), (link("task=%E0%A4%A"), ["type": "inbox"]),
            (link("task=" + encoded(String(repeating: "😀", count: 250))), ["type": "task", "taskId": String(repeating: "😀", count: 250)]),
            (link("task=" + encoded(String(repeating: "😀", count: 250) + "x")), ["type": "none"]),
            (link("project=" + String(repeating: "p", count: 500)), ["type": "project", "projectId": String(repeating: "p", count: 500)]),
            (link("project=" + String(repeating: "p", count: 501)), ["type": "none"]),
        ]
        for (index, entry) in cases.enumerated() {
            let (url, expected) = entry
            let actual = try await route(core, url)
            XCTAssertEqual(actual, expected, "Synthetic entity-link case \(index)")
        }
        XCTAssertEqual(try rows(), before)
        XCTAssertFalse(FileManager.default.fileExists(atPath: database.appendingPathExtension("pending.json").path))
    }

    func testUnsupportedSchemesAndCapabilitiesStayClosed() async throws {
        try await seed()
        let core = host(); _ = try await core.start()
        let before = try rows()
        for url in ["mindwtr://open?task=reference-task", "https://open?task=reference-task",
                    "mindwtr-native-row://open?task=reference-task",
                    "mindwtr-native-dev://global-search?q=PRIVATE", "mindwtr-native-dev://share", "mindwtr-native-dev://oauth",
                    link("area=a"), link("task=&project=%20&area=a"), "PRIVATE_BAD_URL", ""] {
            let actual = try await route(core, url)
            XCTAssertEqual(actual, ["type": "none"])
        }
        do {
            _ = try await core.call("menuRead", argumentsJSON: json(["entryPoint", "{}"]))
            XCTFail("Generic entryPoint must remain unavailable")
        } catch { XCTAssertTrue(error is HostFailure || error is CoreHostRejection) }
        XCTAssertEqual(try rows(), before)
    }

    func testWidgetScreenLinksResolveSharedRoutesWithoutDomainWrites() async throws {
        try await seed()
        let core = host(); _ = try await core.start()
        let before = try rows()
        let routes: [(String, [String: String])] = [
            ("/focus", ["type": "focus"]), ("/inbox", ["type": "inbox"]), ("/waiting", ["type": "waiting"]),
            ("/someday", ["type": "someday"]), ("/calendar", ["type": "calendar"]), ("/capture-quick?mode=text", ["type": "capture"]),
            ("open-feature?feature=projects", ["type": "projects"]), ("open-feature?feature=review", ["type": "review"]),
            ("open-feature?feature=calendar", ["type": "calendar"]), ("open-feature?feature=inbox", ["type": "inbox"]),
            ("/widget-list/next", ["type": "widgetList", "listId": "next"]), ("/widget-list/upcoming", ["type": "widgetList", "listId": "upcoming"]),
            ("/widget-list/filter%3Acalls", ["type": "contexts", "savedFilterId": "calls"]),
            ("/widget-list/filter%3Acalls?source=shortcut", ["type": "contexts", "savedFilterId": "calls"]),
            ("/widget-list/filter%3Afocus-only", ["type": "focusFilter", "savedFilterId": "focus-only"]),
            ("/widget-list/filter%3Afocus-only?source=shortcut", ["type": "focusFilter", "savedFilterId": "focus-only"]),
            ("/capture?title=PRIVATE&requestId=0f8fad5b-d9cb-469f-a165-70867728950e", ["type": "shortcutCapture"]),
            ("/widget-list/filter%3Anext-only", ["type": "widgetList", "listId": "filter:next-only"]), ("/widget-list/filter%3Amissing", ["type": "widgetList", "listId": "filter:missing"]),
            ("/widget-list/context%3A%40phone", ["type": "widgetList", "listId": "context:@phone"]), ("/widget-list/project%3Ap", ["type": "none"]),
            ("/widget-list/%E0%A4%A", ["type": "none"]),
            ("/not-a-route", ["type": "none"]),
        ]
        for (path, expected) in routes {
            let production = try await productionRoute(core, "mindwtr://" + path)
            let development = try await route(core, "mindwtr-native-dev://" + path)
            XCTAssertEqual(production, expected, path)
            XCTAssertEqual(development, expected, path)
        }
        let unavailable = try await productionRoute(core, "mindwtr://capture?note=PRIVATE")
        XCTAssertEqual(unavailable, ["type": "notice", "title": "Capture shortcut unavailable",
                                     "message": "Mindwtr could not read a task title from that shortcut link."])
        for url in ["mindwtr://global-search?q=PRIVATE", "mindwtr-native-dev:///focus"] {
            let value = try await productionRoute(core, url)
            XCTAssertEqual(value, ["type": "none"])
        }
        let foreign = try await route(core, "mindwtr:///focus")
        XCTAssertEqual(foreign, ["type": "none"])
        XCTAssertEqual(try rows(), before)
        XCTAssertFalse(FileManager.default.fileExists(atPath: database.appendingPathExtension("pending.json").path))
    }

    func testContextAutomationLinkBuildsTheRNNotificationAndItsTapOpensContexts() async throws {
        try await seed()
        do {
            let sql = try SQLiteBridge(url: database); defer { sql.close() }
            _ = try sql.execute("INSERT INTO tasks(id,title,status,contexts,tags,description,createdAt,updatedAt,deletedAt,rev,revBy,isFocusedToday,pushCount,showFutureRecurrence,suppressMindwtrReminders) VALUES ('home-task','Call home','next',?,'[]','PRIVATE_NOTES',?,?,NULL,3,'fixture',0,0,0,0)",
                                parametersJSON: json([json(["@home"]), at, at]))
        }
        let core = host(); _ = try await core.start()
        let before = try rows(), namespace = "tech.dongdongbh.mindwtr.native.dev"
        let raw = try await core.call("iosContextAutomation", argumentsJSON: json(["mindwtr://activate-context?context=home"]))
        let reply = try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: String])
        XCTAssertEqual(Set(reply.keys), ["type", "title", "message", "context"])
        XCTAssertEqual(reply["type"], "notify")
        XCTAssertEqual(reply["context"], "@home")
        XCTAssertTrue(reply["message"]?.contains("Call home") == true)
        let request = try XCTUnwrap(NativeContextAutomationNotification.request(title: XCTUnwrap(reply["title"]),
            message: XCTUnwrap(reply["message"]), context: XCTUnwrap(reply["context"]), namespace: namespace))
        let response = try XCTUnwrap(NativeReminderResponse.capture(request, deliveredAt: Date(), receivedAt: Date(),
            actionIdentifier: UNNotificationDefaultActionIdentifier, namespace: namespace))
        let opened = try await core.call("iosNotificationOpen", argumentsJSON: json([response.payloadJSON]))
        XCTAssertEqual(try XCTUnwrap(NativeJSON.jsonObject(with: Data(opened.utf8)) as? [String: String]), ["type": "contexts", "token": "@home"])
        for url in ["mindwtr-native-dev://activate-context/home", "mindwtr://deactivate-context?context=home",
                    "mindwtr://activate-context?context=garden", "https://activate-context?context=home"] {
            let quiet = try await core.call("iosContextAutomation", argumentsJSON: json([url]))
            XCTAssertEqual(try XCTUnwrap(NativeJSON.jsonObject(with: Data(quiet.utf8)) as? [String: String]), ["type": "none"], url)
        }
        let developmentRoute = try await route(core, "mindwtr-native-dev://activate-context/home")
        let productionAutomationRoute = try await productionRoute(core, "mindwtr://activate-context?context=home")
        XCTAssertEqual(developmentRoute, ["type": "contextAutomation"])
        XCTAssertEqual(productionAutomationRoute, ["type": "contextAutomation"])
        for input in ["[]", "[1]", "[\"a\",\"b\"]", try json([String(repeating: "x", count: 16_001)])] {
            do { _ = try await core.call("iosContextAutomation", argumentsJSON: input); XCTFail("Expected bounded context automation refusal") } catch {}
        }
        XCTAssertEqual(try rows(), before)
    }

    func testShortcutCaptureLinkReadsTheRNPrefillAndOpensEachRequestOnce() async throws {
        try await seed()
        let request = "0f8fad5b-d9cb-469f-a165-70867728950e"
        let core = host(); _ = try await core.start()
        let before = try rows()
        func draft(_ url: String) async throws -> [String: Any] {
            let raw = try await core.call("iosShortcutCaptureDraft", argumentsJSON: json([url]))
            return try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        }
        func same(_ value: [String: Any], _ expected: [String: Any]) throws -> Bool { try json(value) == json(expected) }
        let encodedProject = encoded(projectID)
        let full = try await draft("mindwtr:///capture?title=C%2B%2B%20call&requestId=" + request.uppercased()
            + "&note=Ask%20twice&tags=errand,%23home&project=" + encodedProject)
        XCTAssertTrue(try same(full, ["type": "draft", "captureId": request, "text": "C++ call", "note": "Ask twice",
                                      "projectId": projectID, "tags": ["#errand", "#home"]]))
        let created = try await draft("mindwtr-native-dev:///capture?title=Plan&project=New%20Garden")
        XCTAssertTrue(try same(created, ["type": "draft", "captureId": "", "text": "Plan +\"New Garden\"", "note": "", "projectId": "", "tags": [String]()]))
        let spaced = try await draft("mindwtr:///capture?title=Plan&tags=two%20words")
        XCTAssertEqual(spaced["tags"] as? [String], ["#two words"])
        let archived = try await draft("mindwtr:///capture?title=Plan&project=archived-project")
        XCTAssertEqual(archived["projectId"] as? String, "")
        XCTAssertEqual(archived["text"] as? String, "Plan")
        for url in ["mindwtr:///capture?note=Only", "https:///capture?title=Plan", "mindwtr:///focus"] {
            let quiet = try await draft(url)
            XCTAssertEqual(quiet as? [String: String], ["type": "none"], url)
        }
        XCTAssertEqual(try rows(), before)
        do {
            let sql = try SQLiteBridge(url: database); defer { sql.close() }
            _ = try sql.execute("INSERT INTO tasks(id,title,status,contexts,tags,description,createdAt,updatedAt,deletedAt,rev,revBy,isFocusedToday,pushCount,showFutureRecurrence,suppressMindwtrReminders) VALUES (?,'PRIVATE_TASK','inbox','[]','[]','PRIVATE_NOTES',?,?,NULL,3,'fixture',0,0,0,0)",
                                parametersJSON: json([request, at, at]))
        }
        await core.close()
        let reopened = host(); _ = try await reopened.start()
        let raw = try await reopened.call("iosShortcutCaptureDraft", argumentsJSON: json(["mindwtr:///capture?title=Plan&requestId=" + request]))
        XCTAssertEqual(try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: String]), ["type": "none"])
        for input in ["[]", "[1]", "[\"a\",\"b\"]", try json([String(repeating: "x", count: 16_001)])] {
            do { _ = try await reopened.call("iosShortcutCaptureDraft", argumentsJSON: input); XCTFail("Expected bounded shortcut capture refusal") } catch {}
        }
    }

    func testWidgetListReadServesTheRNListScreenWithoutDomainWrites() async throws {
        try await seed()
        let core = host(); _ = try await core.start()
        let before = try rows()
        func list(_ id: String, offset: Int = 0, limit: Int = 50) async throws -> [String: Any] {
            let raw = try await core.call("menuRead", argumentsJSON: json(["widgetList", json(["id": id, "offset": offset, "limit": limit])]))
            return try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        }
        for id in ["next", "upcoming", "filter:focus-only", "filter:next-only", "context:@phone", "tag:#errand"] {
            let value = try await list(id)
            XCTAssertEqual(value["version"] as? Int, 1, id)
            XCTAssertEqual(value["id"] as? String, id)
            XCTAssertEqual(value["found"] as? Bool, true, id)
            XCTAssertFalse((value["title"] as? String ?? "").isEmpty, id)
            XCTAssertFalse((value["revision"] as? String ?? "").isEmpty, id)
            let rows = try XCTUnwrap(value["rows"] as? [[String: Any]], id)
            XCTAssertEqual(rows.count, min(50, value["total"] as? Int ?? -1), id)
            XCTAssertEqual(value["empty"] is NSNull, !rows.isEmpty, id)
        }
        let focusFilter = try await list("filter:focus-only")
        XCTAssertEqual(focusFilter["title"] as? String, "Focus only")
        let missing = try await list("filter:missing")
        XCTAssertEqual(missing["found"] as? Bool, false)
        XCTAssertEqual((missing["rows"] as? [Any])?.count, 0)
        XCTAssertNotNil((missing["empty"] as? [String: Any])?["message"] as? String)
        for input in [["id": ""], ["id": String(repeating: "x", count: 1_025)], ["id": "next", "limit": 101],
                      ["id": "next", "offset": -1], ["id": "next", "extra": true]] as [[String: Any]] {
            do {
                _ = try await core.call("menuRead", argumentsJSON: json(["widgetList", json(input)]))
                XCTFail("Expected bounded widget list input refusal")
            } catch {}
        }
        XCTAssertEqual(try rows(), before)
    }

    private func seedPersonPage() async throws {
        try await seed()
        let sqlite = try SQLiteBridge(url: database)
        defer { sqlite.close() }
        let at = "2026-01-01T00:00:00.000Z"
        for (id, status, person, start) in [("person-waits", "waiting", "Ana", NSNull()), ("person-topic-a", "next", "Ana", NSNull()),
                                            ("person-topic-b", "inbox", "Ana", NSNull()), ("person-topic-c", "next", "Ana", NSNull()),
                                            ("person-later", "next", "Ana", "2099-01-15"), ("person-other", "next", "Bo", NSNull())] as [(String, String, String, Any)] {
            _ = try sqlite.execute("INSERT INTO tasks (id, title, status, assignedTo, startTime, waitingSince, tags, contexts, createdAt, updatedAt, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                                   parametersJSON: json([id, "Title " + id, status, person, start, status == "waiting" ? at as Any : NSNull(), "[]", "[]", at, at, 1]))
        }
    }

    func testPersonPageReadsTheSectionsAndTheOwnOrderWithoutDomainWrites() async throws {
        try await seedPersonPage()
        let core = host(); _ = try await core.start()
        let before = try rows()
        func read(_ name: String, _ input: [String: Any]) async throws -> [String: Any] {
            let raw = try await core.call("menuRead", argumentsJSON: json([name, json(input)]))
            return try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        }
        func shown(_ page: [String: Any]) -> [String] {
            (page["items"] as? [[String: Any]] ?? []).map { item in
                (item["row"] as? [String: Any])?["id"] as? String ?? "\(item["type"] ?? ""):\(item["id"] ?? "")"
            }
        }
        func waitingSince(_ row: [String: Any]?) -> [String] {
            ((row?["meta"] as? [String: Any])?["parts"] as? [[String: Any]] ?? [])
                .filter { $0["kind"] as? String == "waitingSince" }.compactMap { $0["text"] as? String }
        }
        let closed = try await read("person", ["person": "Ana", "order": NSNull(), "laterOpen": false, "offset": 0, "limit": 50])
        XCTAssertEqual(shown(closed), ["section:waiting", "person-waits", "section:discuss", "person-topic-a", "person-topic-b", "person-topic-c", "section:later"])
        XCTAssertEqual(closed["person"] as? String, "Ana")
        XCTAssertEqual((closed["allTasks"] as? [String: Any])?["query"] as? String, "person:\"Ana\"")
        XCTAssertEqual(waitingSince((closed["items"] as? [[String: Any]])?[1]["row"] as? [String: Any]).count, 1)
        let open = try await read("person", ["person": "Ana", "order": NSNull(), "laterOpen": true, "offset": 0, "limit": 50])
        XCTAssertEqual(shown(open).suffix(2), ["section:later", "person-later"])

        let moved = try await read("personOrder", ["person": "Ana", "order": NSNull(), "move": ["taskId": "person-topic-c", "after": NSNull()]])
        XCTAssertEqual(shown(moved), ["person-topic-c", "person-topic-a", "person-topic-b"])
        let order = try XCTUnwrap(moved["order"] as? String)
        let ordered = try await read("person", ["person": "Ana", "order": order, "laterOpen": false, "offset": 0, "limit": 50])
        XCTAssertEqual(Array(shown(ordered)[3...5]), ["person-topic-c", "person-topic-a", "person-topic-b"])

        let waiting = try await read("waiting", ["person": "Ana", "personPage": true, "offset": 0, "limit": 50])
        XCTAssertEqual((waiting["personPage"] as? [String: Any])?["person"] as? String, "Ana")
        XCTAssertFalse(((waiting["personPage"] as? [String: Any])?["label"] as? String ?? "").isEmpty)
        XCTAssertEqual(waitingSince((waiting["rows"] as? [[String: Any]])?.first).count, 1)

        let page: [String: Any] = ["person": "Ana", "offset": 0, "limit": 50]
        for (name, wrong) in [("person", ["person": ""]), ("person", ["limit": 101]), ("person", ["offset": -1]), ("person", ["order": 4]),
                              ("person", ["laterOpen": 1]), ("person", ["extra": true]),
                              ("personOrder", ["person": ""]), ("personOrder", ["order": true]), ("personOrder", ["move": ["taskId": "person-topic-a"]]),
                              ("personOrder", ["move": ["taskId": "", "after": NSNull()]]), ("personOrder", ["extra": true])] as [(String, [String: Any])] {
            do {
                _ = try await read(name, (name == "person" ? page : ["person": "Ana"]).merging(wrong) { $1 })
                XCTFail("Expected a refusal of \(name) \(wrong)")
            } catch { XCTAssertTrue(String(describing: error).contains("INVALID_INPUT"), "\(name) \(wrong): \(error)") }
        }
        XCTAssertEqual(try rows(), before)
    }

    func testReadWaitsForCanonicalStartup() async throws {
        try await seed()
        let core = host()
        do {
            _ = try await route(core, link("task=reference-task"))
            XCTFail("No destination may resolve before startup")
        } catch { XCTAssertTrue(error is HostFailure || error is CoreHostRejection) }
        _ = try await core.start()
        let actual = try await route(core, link("task=reference-task"))
        XCTAssertEqual(actual, ["type": "task", "taskId": "reference-task"])
    }

    func testTransportAndUTF16BoundsRejectBeforeInvokeWithoutPoisoningHost() async throws {
        try await seed()
        let core = host(); _ = try await core.start()
        let before = try rows(), prefix = link("task=reference-task&ignored=")
        let available = 16_000 - prefix.utf16.count
        let exactURL = prefix + String(repeating: "😀", count: available / 2) + String(repeating: "x", count: available % 2)
        XCTAssertEqual(exactURL.utf16.count, 16_000)
        let exact = try await route(core, exactURL)
        XCTAssertEqual(exact, ["type": "task", "taskId": "reference-task"])
        let validArgs = try json([link("task=reference-task")])
        let transport = validArgs + String(repeating: " ", count: 128_000 - validArgs.utf8.count)
        XCTAssertEqual(transport.utf8.count, 128_000)
        let exactTransport = try await core.call("iosEntityOpen", argumentsJSON: transport)
        XCTAssertEqual(try XCTUnwrap(NativeJSON.jsonObject(with: Data(exactTransport.utf8)) as? [String: String]), ["type": "task", "taskId": "reference-task"])
        for raw in ["null", "{}", "[1]", "[true]", "[null]", "[{}]", "[]", "[\"one\",\"two\"]", "PRIVATE_BAD_JSON",
                    try json([exactURL + "x"]), transport + " "] {
            do {
                _ = try await core.call("iosEntityOpen", argumentsJSON: raw)
                XCTFail("Expected bounded entity input refusal")
            } catch let failure as HostFailure { XCTAssertTrue(failure.message.hasPrefix("INVALID_INPUT:")) }
        }
        let afterInvalid = try await route(core, link("task=reference-task"))
        XCTAssertEqual(afterInvalid, ["type": "task", "taskId": "reference-task"])
        XCTAssertEqual(try rows(), before)
        XCTAssertFalse(FileManager.default.fileExists(atPath: database.appendingPathExtension("pending.json").path))
    }

    private func productionRoute(_ core: CoreHost, _ url: String) async throws -> [String: String] {
        let raw = try await core.call("iosProductionWidgetTaskOpen", argumentsJSON: json([url]))
        return try XCTUnwrap(NativeJSON.jsonObject(with: Data(raw.utf8)) as? [String: String])
    }

    func testActualProductionTaskLookupUsesCurrentLibraryAndKeepsDevReadClosed() async throws {
        try await seed()
        let core = host(); _ = try await core.start()
        let before = try rows()
        let values: [(String, [String: String])] = [
            ("mindwtr://open?task=" + encoded(taskID), ["type": "task", "taskId": taskID]),
            ("MINDWTR:///OPEN?task=" + encoded(taskID), ["type": "task", "taskId": taskID]),
            ("mindwtr://open?task=reference-task", ["type": "task", "taskId": "reference-task"]),
            ("mindwtr://open?task=missing", ["type": "inbox"]),
            ("mindwtr://open?task=deleted-task", ["type": "inbox"]),
            ("mindwtr://open?task=missing&project=" + encoded(projectID), ["type": "inbox"]),
            ("mindwtr://open?task=" + encoded(taskID) + "&library=other&mode=rehearsal", ["type": "task", "taskId": taskID])]
        for (url, expected) in values {
            let production = try await productionRoute(core, url), dev = try await route(core, url)
            XCTAssertEqual(production, expected)
            XCTAssertEqual(dev, ["type": "none"])
        }
        for url in [link("task=reference-task"), "https://open?task=reference-task",
                    "mindwtr://open?project=" + encoded(projectID), "mindwtr://open?area=a"] {
            let value = try await productionRoute(core, url)
            XCTAssertEqual(value, ["type": "none"])
        }
        XCTAssertEqual(try rows(), before)
        XCTAssertFalse(FileManager.default.fileExists(atPath: database.appendingPathExtension("pending.json").path))
    }

    func testProductionTaskReadRetainsStartupRestrictedAndTransportBounds() async throws {
        try await seed()
        let core = host(), url = "mindwtr://open?task=reference-task"
        do { _ = try await productionRoute(core, url); XCTFail("Canonical startup must precede resolution") } catch {}
        _ = try await core.start()
        let before = try rows(), prefix = url + "&ignored="
        let remaining = 16_000 - prefix.utf16.count
        let exact = prefix + String(repeating: "😀", count: remaining / 2) + String(repeating: "x", count: remaining % 2)
        let exactTarget = try await productionRoute(core, exact)
        XCTAssertEqual(exactTarget, ["type": "task", "taskId": "reference-task"])
        let valid = try json([url]), transport = valid + String(repeating: " ", count: 128_000 - valid.utf8.count)
        _ = try await core.call("iosProductionWidgetTaskOpen", argumentsJSON: transport)
        for input in ["null", "{}", "[]", "[true]", "[1]", "[null]", "[{}]", "[\"a\",\"b\"]", try json([exact + "x"]), transport + " "] {
            do { _ = try await core.call("iosProductionWidgetTaskOpen", argumentsJSON: input); XCTFail("Expected bounded production task URL refusal") } catch {}
        }
        let restricted = CoreHost(databaseURL: database, bundleURL: bundle, workspaceMode: .restricted)
        addTeardownBlock { await restricted.close() }
        do { _ = try await productionRoute(restricted, url); XCTFail("Restricted hosts cannot dispatch production links") } catch {}
        XCTAssertEqual(try rows(), before)
        let devTarget = try await route(core, link("task=reference-task"))
        XCTAssertEqual(devTarget, ["type": "task", "taskId": "reference-task"])
    }

    func testColdRetainedProductionTaskURLResolvesActualTaskBeforeExistingFinishReceipt() async throws {
        try await seed()
        let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            .appendingPathComponent(".mindwtr-native-tests/personal-intake/" + UUID().uuidString.lowercased() + "/home", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: home.deletingLastPathComponent()) }
        let fixtureRoute = try NativePersonalIntakeRoute.fixture(home: home)
        let intake = try NativePersonalIntake(route: fixtureRoute, diagnostic: { _ in })
        addTeardownBlock { await intake.close() }
        let event = try NativePersonalIntakeEvent.url("mindwtr://open?task=" + encoded(taskID))
        let captured = try await intake.capture(event)
        XCTAssertEqual(captured.stage, .captured)
        await intake.close()
        let cold = try NativePersonalIntake(route: fixtureRoute, diagnostic: { _ in })
        addTeardownBlock { await cold.close() }
        let pending = try await cold.pendingPage(), original = try XCTUnwrap(pending.items.first)
        XCTAssertEqual(Data(try XCTUnwrap(original.event?.text).utf8), Data(try XCTUnwrap(event.text).utf8))
        let admitting = try await cold.markAdmitting(original)
        let core = host(); _ = try await core.start()
        let before = try rows(), target = try await productionRoute(core, XCTUnwrap(admitting.event?.text))
        XCTAssertEqual(target, ["type": "task", "taskId": taskID])
        let viewJSON = try await core.call("taskView", argumentsJSON: json([json(["id": XCTUnwrap(target["taskId"])])]))
        let view = try XCTUnwrap(NativeJSON.jsonObject(with: Data(viewJSON.utf8)) as? [String: Any])
        let presentedRows = try XCTUnwrap(view["rows"] as? [[String: Any]])
        XCTAssertEqual(presentedRows.first?["type"] as? String, "title")
        XCTAssertEqual(presentedRows.first?["value"] as? String, "PRIVATE_TASK")
        XCTAssertFalse(try XCTUnwrap(view["revision"] as? String).isEmpty)
        try await cold.finish(admitting, outcome: .completed)
        let receipt = try await cold.settleFinish(admitting, outcome: .completed)
        XCTAssertEqual(receipt.id, event.id); XCTAssertEqual(receipt.sequence, admitting.sequence)
        XCTAssertEqual(receipt.outcome, .completed); XCTAssertEqual(receipt.kind, .url)
        XCTAssertEqual(try rows(), before)
        await cold.close(); await core.close()
        let terminal = try NativePersonalIntake(route: fixtureRoute, diagnostic: { _ in })
        addTeardownBlock { await terminal.close() }
        let page = try await terminal.pendingPage(); XCTAssertTrue(page.items.isEmpty)
        let replay = try await terminal.capture(event)
        XCTAssertEqual(replay.stage, .terminal); XCTAssertNil(replay.event); XCTAssertEqual(replay.outcome, .completed)
    }
}
