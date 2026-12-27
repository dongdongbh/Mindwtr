import XCTest
import Foundation
import Darwin
import Security
@testable import MindwtrNativeCore

#if os(macOS)
final class AppUpdateRescueTests: XCTestCase {
    private enum SyncAfter { case sameSession, restart }
    private let layout = AppFolderLayout.production
    private let password = "synthetic-rescue-credential"
    private var root: URL!, bundle: URL!, remote: ForegroundDAVStore!, hostname: String!
    private var savedFolders: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Fixtures/app-folders-v1.4.0", isDirectory: true)
    }
    private var webdav: [String: Any] {
        ["url": "https://\(hostname!)/sync/data.json", "username": "synthetic", "password": password, "allowInsecureHttp": false]
    }

    override func setUpWithError() throws {
        guard let source = ProcessInfo.processInfo.environment["MINDWTR_CORE_BUNDLE"] else { throw XCTSkip("Actual iOS bundle required") }
        root = AppFolderLayout.fixtures.appendingPathComponent("rescue-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        bundle = try NativeSyntheticSecretFixture.makeBundle(source: URL(fileURLWithPath: source), directory: root)
    }
    override func tearDownWithError() throws {
        if let hostname { ForegroundDAVProtocol.remove(hostname) }
        if let root { try FileManager.default.removeItem(at: root) }
    }

    private func newRemote() throws {
        if let hostname { ForegroundDAVProtocol.remove(hostname) }
        hostname = "rescue-" + UUID().uuidString.lowercased() + ".invalid"
        remote = ForegroundDAVStore(expectedAuthorization: "Basic " + Data("synthetic:\(password)".utf8).base64EncodedString())
        ForegroundDAVProtocol.install(hostname, store: remote)
        remote.seed("/sync/data.json", bytes: Data(#"{"tasks":[],"projects":[],"sections":[],"areas":[],"settings":{}}"#.utf8))
    }
    private func remoteFile(_ name: String) throws -> Data? { remote.bytes("/sync/" + name) }

    private func fileRecord(_ url: URL) throws -> String {
        var info = stat()
        guard lstat(url.path, &info) == 0 else { throw HostFailure("The saved folder has no \(url.lastPathComponent)") }
        return "\(info.st_dev):\(info.st_ino)"
    }
    private var phoneRestarts = false
    private func updatedApp(_ name: String) throws -> URL {
        let folder = root.appendingPathComponent(UUID().uuidString + "/Application/" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: savedFolders.appendingPathComponent(name), to: folder)
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("Library/Caches"), withIntermediateDirectories: true)
        if !name.hasPrefix("speech") {
            try FileManager.default.createDirectory(at: folder.appendingPathComponent("Documents/attachments"), withIntermediateDirectories: true)
        }
        let database = layout.database(folder).deletingLastPathComponent()
        for journal in try FileManager.default.contentsOfDirectory(at: database, includingPropertiesForKeys: nil) where journal.pathExtension == "json" {
            var text = try String(contentsOf: journal, encoding: .utf8)
            while let marker = text.range(of: #"\\*/APP_FOLDER"#, options: .regularExpression) {
                let separator = String(text[marker].dropLast("APP_FOLDER".count))
                text.replaceSubrange(marker, with: folder.pathComponents.dropFirst().map { separator + $0 }.joined())
            }
            while let marker = text.range(of: #"FILE_RECORD\([^)]*\)"#, options: .regularExpression) {
                let path = String(text[marker].dropFirst("FILE_RECORD(".count).dropLast())
                text.replaceSubrange(marker, with: try fileRecord(folder.appendingPathComponent(path)))
            }
            try Data(text.utf8).write(to: journal)
        }
        let app = try layout.move(folder)
        if phoneRestarts { try layout.restartPhone(app) }
        return app
    }
    private func clearCaches(_ app: URL) throws {
        for file in try FileManager.default.contentsOfDirectory(at: layout.cache(app), includingPropertiesForKeys: nil) { try FileManager.default.removeItem(at: file) }
    }
    private func start(_ app: URL) async throws -> CoreHost {
        let host = newHost(app)
        _ = try await host.start()
        return host
    }
    private func newHost(_ app: URL, actualBundle: Bool = false) -> CoreHost {
        let faults = HostIOFaults(), configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ForegroundDAVProtocol.self]; faults.httpConfiguration = configuration
        faults.secretService = "mindwtr.native-keychain.fixture." + UUID().uuidString.lowercased()
        faults.secretStatus = { operation, _ in actualBundle && operation != "get" ? nil : errSecItemNotFound }
        let actual = ProcessInfo.processInfo.environment["MINDWTR_CORE_BUNDLE"].map { URL(fileURLWithPath: $0) }
        let host = layout.host(app, bundle: actualBundle ? actual ?? bundle : bundle, faults: faults)
        addTeardownBlock { await host.close() }
        return host
    }
    private func json(_ value: Any) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self) }
    private func object(_ text: String) throws -> [String: Any] { try XCTUnwrap(NativeJSON.jsonObject(with: Data(text.utf8)) as? [String: Any]) }
    private func rows(_ app: URL, _ sql: String) throws -> [[String: Any]] {
        let connection = try SQLiteBridge(url: layout.database(app)); defer { connection.close() }
        return try XCTUnwrap(NativeJSON.jsonObject(with: Data(connection.execute(sql).utf8)) as? [[String: Any]])
    }
    private func tasks(_ app: URL) throws -> [[String: Any]] { try rows(app, "SELECT * FROM tasks WHERE deletedAt IS NULL ORDER BY rowid") }
    private func attachments(_ task: [String: Any]) throws -> [[String: Any]] {
        guard let text = task["attachments"] as? String else { return [] }
        return try XCTUnwrap(NativeJSON.jsonObject(with: Data(text.utf8)) as? [[String: Any]])
    }
    private func leftovers(_ app: URL) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: layout.database(app).deletingLastPathComponent().path).filter { $0.hasSuffix(".json") }
    }

    private func openAudio(_ host: CoreHost, _ app: URL, _ task: [String: Any]) async throws -> Data {
        let list = try attachments(task), audio = try XCTUnwrap(list.first { $0["mimeType"] as? String == "audio/mp4" })
        let answer = try object(await host.prepareTaskFileOpen(requestJSON: json(["owner": ["kind": "task", "taskId": XCTUnwrap(task["id"]), "attachments": list],
            "attachmentId": XCTUnwrap(audio["id"])])))
        XCTAssertEqual(answer["status"] as? String, "available")
        let opened = try XCTUnwrap(((answer["open"] as? [String: Any])?["attachment"] as? [String: Any])?["uri"] as? String)
        let file = try XCTUnwrap(URL(string: opened))
        XCTAssertTrue(file.path.hasPrefix(app.path), "The audio opens from the folder of the updated app")
        return try Data(contentsOf: file)
    }
    private func addAndEdit(_ host: CoreHost, _ app: URL) async throws {
        let opened = try object(await host.call("captureOpen"))
        let added = try object(await host.call("captureSubmit", argumentsJSON: json([json(["text": "Added after the update",
            "options": XCTUnwrap(opened["options"]), "captureId": UUID().uuidString.lowercased(), "openAfterSave": false])])))
        let id = try XCTUnwrap(added["taskId"] as? String)
        _ = try await host.call("saveDraft", argumentsJSON: json([json(["id": id, "base": ["title": "Added after the update"], "patch": ["title": "Edited after the update"],
            "scheduleBase": ["startTime": NSNull(), "dueDate": NSNull(), "relativeStartOffset": NSNull(), "reviewAt": NSNull()]] as [String: Any])]))
        XCTAssertEqual(try tasks(app).filter { $0["title"] as? String == "Edited after the update" }.count, 1)
    }
    private func command(_ host: CoreHost, _ name: String, _ input: [String: Any] = [:]) async throws -> [String: Any] {
        let reply = try object(await host.foregroundSync(command: name, requestJSON: json(input)))
        XCTAssertEqual(reply["ok"] as? Bool, true, name)
        return reply["value"] as? [String: Any] ?? [:]
    }
    private func sync(_ host: CoreHost, titles: [String]) async throws {
        try newRemote()
        _ = try await command(host, "syncStored")
        _ = try await command(host, "openSyncSettings")
        _ = try await command(host, "selectSyncBackend", ["requestId": UUID().uuidString.lowercased(), "option": "webdav"])
        _ = try await command(host, "testSyncConnection", ["webdav": webdav])
        for name in ["saveSyncBackend", "syncNow"] {
            let settings = try await command(host, "syncSettings"), revision = try XCTUnwrap(settings["configRevision"] as? String)
            _ = try await command(host, name, ["requestId": UUID().uuidString.lowercased(), "revision": revision, "webdav": webdav])
        }
        let sent = try object(String(decoding: XCTUnwrap(remoteFile("data.json")), as: UTF8.self))
        let sentTitles = try XCTUnwrap(sent["tasks"] as? [[String: Any]]).compactMap { $0["title"] as? String }
        for title in titles + ["Edited after the update"] { XCTAssertEqual(sentTitles.filter { $0 == title }.count, 1, "\(title) reaches the server once: \(sentTitles)") }
    }

    func testVoiceRecordingsThat140CouldNotSaveComeBackAfterTheUpdate() async throws {
        var failures: [String] = [], finished = 0
        let folders = [("voice-typed", true), ("voice-untitled", true), ("voice-typed", false), ("voice-untitled", false)]
        for (name, recordingKept, phoneRestarted) in folders.flatMap({ [($0.0, $0.1, false), ($0.0, $0.1, true)] }) {
            let context = "\(name), recording kept: \(recordingKept), phone restarted: \(phoneRestarted)"
            do {
                let app = try updatedApp(name); if !recordingKept { try clearCaches(app) }
                if phoneRestarted { try layout.restartPhone(app) }
                let host = try await start(app)
                let voice = try XCTUnwrap(tasks(app).last), title = try XCTUnwrap(voice["title"] as? String)
                XCTAssertTrue(title.hasPrefix(name == "voice-typed" ? "Typed voice task" : "Audio Note "), "\(context) \(title)")
                XCTAssertEqual(try tasks(app).count, 3, context); XCTAssertEqual(try leftovers(app), [], context)
                if recordingKept {
                    let audio = try await openAudio(host, app, voice)
                    XCTAssertEqual(audio, Data("synthetic AAC fixture".utf8), context)
                } else {
                    XCTAssertEqual(try attachments(voice).count, 0, context)
                    XCTAssertTrue(layout.log(app).contains("v1.4.1/ios-voice-recording-missing"), context)
                }
                try await addAndEdit(host, app)
                try await sync(host, titles: [title, "Edited title"])
                if recordingKept {
                    let key = try XCTUnwrap(attachments(XCTUnwrap(tasks(app).first { $0["id"] as? String == voice["id"] as? String })).first?["cloudKey"] as? String, context)
                    XCTAssertEqual(try remoteFile(key), Data("synthetic AAC fixture".utf8), context)
                }
                await host.close()
                let again = try await start(app); await again.close()
                XCTAssertEqual(try tasks(app).count, 4, context)
                XCTAssertEqual(layout.log(app).contains("v1.4.1/ios-file-step-after-restart"), phoneRestarted && recordingKept, context)
                finished += 1
            } catch { failures.append("\(context): \(error)") }
        }
        XCTAssertEqual(failures, []); XCTAssertEqual(finished, 8)
    }
    func testSpeechResultsWithAProjectThat140DidNotFinishAreSavedAfterTheUpdate() async throws {
        var failures: [String] = [], finished = 0
        for (name, project) in [("speech-new-project", "Spoken new project"), ("speech-existing-project", "Garden")] {
            do {
                let app = try updatedApp(name), host = try await start(app)
                let spoken = try XCTUnwrap(tasks(app).last)
                XCTAssertEqual(spoken["title"] as? String, "Spoken task", name)
                XCTAssertEqual(try rows(app, "SELECT title FROM projects WHERE id='\(spoken["projectId"] as? String ?? "")'").first?["title"] as? String, project, name)
                XCTAssertEqual(try rows(app, "SELECT id FROM projects WHERE title='\(project)'").count, 1, name)
                XCTAssertEqual(try tasks(app).count, 1, name); XCTAssertEqual(try leftovers(app), [], name)
                try await addAndEdit(host, app)
                try await sync(host, titles: ["Spoken task"])
                await host.close()
                let again = try await start(app); await again.close()
                XCTAssertEqual(try tasks(app).count, 2, name)
                finished += 1
            } catch { failures.append("\(name): \(error)") }
        }
        XCTAssertEqual(failures, []); XCTAssertEqual(finished, 2)
    }
    func testAStuckFileDraftIsSavedOrDiscardedAfterTheUpdateAndAPhoneRestart() async throws {
        phoneRestarts = true; defer { phoneRestarts = false }
        try await testAStuckFileDraftOpensWithItsTextAndSavesAfterTheUpdate()
        try await testDiscardingAStuckFileDraftFreesSyncAfterTheUpdate()
    }
    func testAStuckFileDraftOpensWithItsTextAndSavesAfterTheUpdate() async throws {
        var failures: [String] = [], finished = 0
        for (filesKept, after) in [(true, SyncAfter.sameSession), (true, .restart), (false, .sameSession), (false, .restart)] {
            let context = "files kept: \(filesKept), sync \(after)"
            do {
                let app = try updatedApp("file-draft")
                if !filesKept { try clearCaches(app); try FileManager.default.removeItem(at: app.appendingPathComponent("Documents/attachments")) }
                var host = try await start(app)
                let stuck = try await host.readEditorDraft()
                _ = try await host.recoverAttachmentDraftV3(expectedSession: XCTUnwrap(stuck).sessionID)
                let recovered = try await host.readEditorDraft(), typed = try XCTUnwrap(recovered), draft = try object(typed.payloadJSON)
                let opening = try object(await host.call("editorModel", argumentsJSON: json([typed.taskID])))
                _ = try await host.saveAttachmentDraftComplete(saveRequestJSON: json(["id": typed.taskID, "requestId": UUID().uuidString.lowercased(),
                    "base": XCTUnwrap(draft["touchedBase"]), "patch": XCTUnwrap(draft["edited"]), "scheduleBase": XCTUnwrap(opening["scheduleBase"]),
                    "checklist": ["base": draft["checklistBase"], "value": draft["checklistValue"]],
                    "attachments": ["base": draft["attachmentsBase"], "value": draft["attachments"]]] as [String: Any]),
                    expectedSession: typed.sessionID, expectedGeneration: typed.generation)
                let saved = try XCTUnwrap(tasks(app).first)
                XCTAssertEqual(saved["title"] as? String, "Typed in the draft", context); XCTAssertEqual(saved["description"] as? String, "Typed notes", context)
                XCTAssertEqual(try leftovers(app), [], context)
                if after == .restart { await host.close(); host = try await start(app) }
                try await addAndEdit(host, app)
                try await sync(host, titles: ["Typed in the draft"])
                await host.close()
                finished += 1
            } catch { failures.append("\(context): \(error)") }
        }
        XCTAssertEqual(failures, []); XCTAssertEqual(finished, 4)
    }
    func testDiscardingAStuckFileDraftFreesSyncAfterTheUpdate() async throws {
        var failures: [String] = [], finished = 0
        for (name, after) in [("file-draft", SyncAfter.sameSession), ("file-draft", .restart), ("file-draft-discarded", .sameSession), ("file-draft-discarded", .restart)] {
            let context = "\(name), sync \(after)"
            do {
                let app = try updatedApp(name)
                var host = try await start(app)
                let summary = try object(await host.readAttachmentDraft()), session = try XCTUnwrap(summary["sessionID"] as? String)
                var discardID = (summary["discard"] as? [String: Any])?["requestId"] as? String
                if discardID == nil {
                    let draft = try await host.readEditorDraft(), request = UUID().uuidString.lowercased()
                    _ = try await host.discardAttachmentDraftV3(requestJSON: json(["version": 1, "requestId": request, "sessionID": session,
                        "generation": XCTUnwrap(draft).generation]))
                    discardID = request
                }
                _ = try await host.finishAttachmentDraftDiscardV3(expectedSession: session, requestId: XCTUnwrap(discardID))
                XCTAssertEqual(try leftovers(app), [], context)
                XCTAssertEqual(try tasks(app).first?["title"] as? String, "Task with a file", context)
                if after == .restart { await host.close(); host = try await start(app) }
                try await addAndEdit(host, app)
                try await sync(host, titles: ["Task with a file"])
                await host.close()
                finished += 1
            } catch { failures.append("\(context): \(error)") }
        }
        XCTAssertEqual(failures, []); XCTAssertEqual(finished, 4)
    }

    func testAProjectFileThat140CouldNotAddIsStoppedAndAddedAgainAfterTheUpdate() async throws {
        try await everyStoppedProject("project-file-add") { app, context in
            let host = self.newHost(app), project = "file-add-project"
            do { _ = try await host.start(); XCTFail("\(context): the unfinished file is not reported") } catch is CoreHostProjectFileAddRecovery {}
            let summary = try self.object(await host.projectFileAddSummary()), id = try XCTUnwrap(summary["requestId"] as? String)
            do { _ = try await host.recoverProjectFileAdd(requestId: id); XCTFail("\(context): Try again without a copy") } catch {}
            _ = try await host.abandonProjectFileAdd(requestId: id)
            XCTAssertEqual(try self.leftovers(app), [], context); XCTAssertEqual(try self.projectFiles(app, project).count, 0, context)
            let picked = app.appendingPathComponent("picked-again.txt"); try Data("Added again".utf8).write(to: picked)
            let options = try self.object(await host.call("projectAttachmentEditOptions", argumentsJSON: self.json([self.json(["projectId": project])])))
            let expected = try XCTUnwrap(options["project"] as? [String: Any]).filter { $0.key != "id" }
            _ = try await host.addProviderProjectAttachment(selectedURL: picked, requestJSON: self.json(["requestId": UUID().uuidString.lowercased(), "projectId": project, "expected": expected]))
            return (host, project, Data("Added again".utf8))
        }
    }
    func testAProjectFileThat140CouldNotDownloadIsStoppedAndDownloadedAgainAfterTheUpdate() async throws {
        let server = "project140.invalid", bytes = Data([0, 255, 128, 7]) + Data("Project download / 文\n".utf8), file = "40500000-1111-4111-8111-111111111111"
        let store = ForegroundDAVStore(expectedAuthorization: "Bearer synthetic-token-405"); store.seed("/v1/attachments/\(file).txt", bytes: bytes)
        ForegroundDAVProtocol.install(server, store: store); defer { ForegroundDAVProtocol.remove(server) }
        try await everyStoppedProject("project-file-download") { app, context in
            let host = self.newHost(app, actualBundle: true), project = "project-download-405"
            do { _ = try await host.start(); XCTFail("\(context): the unfinished file is not reported") } catch is CoreHostProjectFileAvailabilityRecovery {}
            let summary = try self.object(await host.projectFileAvailabilitySummary()), id = try XCTUnwrap(summary["requestId"] as? String)
            do { _ = try await host.recoverProjectFileAvailability(requestId: id); XCTFail("\(context): Try again without a copy") } catch {}
            _ = try await host.abandonProjectFileAvailability(requestId: id)
            XCTAssertEqual(try self.leftovers(app), [], context); XCTAssertEqual(try self.projectFiles(app, project).first?["uri"] as? String, "", context)
            let options = try self.object(await host.call("projectAttachmentEditOptions", argumentsJSON: self.json([self.json(["projectId": project])])))
            _ = try await host.foregroundSync(command: "projectAttachmentDownload", requestJSON: self.json(["projectId": project, "attachmentId": file, "revision": XCTUnwrap(options["revision"] as? String)]))
            return (host, project, bytes)
        }
    }
    private func projectFiles(_ app: URL, _ project: String) throws -> [[String: Any]] {
        try attachments(XCTUnwrap(rows(app, "SELECT attachments FROM projects WHERE id='\(project)'").first))
    }
    private func everyStoppedProject(_ name: String, _ stopAndRepeat: (URL, String) async throws -> (CoreHost, String, Data)) async throws {
        var failures: [String] = [], finished = 0; defer { phoneRestarts = false }
        for (restarted, cacheKept) in [(false, true), (false, false), (true, true), (true, false)] {
            let context = "\(name), phone restarted: \(restarted), cache kept: \(cacheKept)"
            do {
                phoneRestarts = restarted
                let app = try updatedApp(name); if !cacheKept { try clearCaches(app) }
                let (host, project, bytes) = try await stopAndRepeat(app, context)
                XCTAssertEqual(try leftovers(app), [], context); XCTAssertEqual(layout.log(app).contains("v1.4.1/ios-file-step-after-restart"), restarted, context)
                try await addAndEdit(host, app); await host.close()
                let again = try await start(app), files = try projectFiles(app, project)
                XCTAssertEqual(files.count, 1, context)
                let saved = try XCTUnwrap(URL(string: XCTUnwrap(files.first?["uri"] as? String)))
                XCTAssertEqual(try Data(contentsOf: layout.managed(app).appendingPathComponent(saved.lastPathComponent)), bytes, context)
                XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: layout.managed(app).path).filter { $0 != ".mindwtr-attachment-installer.lock" }, [saved.lastPathComponent], context)
                let opened = try object(await again.prepareProjectFileOpen(requestJSON: json(["projectId": project, "attachmentId": XCTUnwrap(files.first?["id"])])))
                XCTAssertEqual((opened["open"] as? [String: Any])?["kind"] as? String, "file", context)
                await again.close(); finished += 1
            } catch { failures.append("\(context): \(error)") }
        }
        XCTAssertEqual(failures, []); XCTAssertEqual(finished, 4)
    }
}
#endif
