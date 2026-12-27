import XCTest
@testable import MindwtrNativeCore

final class CaptureDraftFileTests: XCTestCase {
    private var file: CaptureDraftFile!
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        file = CaptureDraftFile(databaseURL: folder.appendingPathComponent("core.sqlite"))
    }

    override func tearDownWithError() throws { try FileManager.default.removeItem(at: folder) }

    private let call = CaptureDraft(captureID: "capture-1", text: "Call the bank", note: "Ask about the fee")
    private let linked = CaptureDraft(captureID: "capture-2", text: "From a shortcut", note: "")

    func testTypedTextIsReadBackAndRemovedAfterSaveOrClose() throws {
        XCTAssertEqual(try file.readOldestFirst(), [])
        try file.keep(call)
        XCTAssertEqual(try file.readOldestFirst(), [call])
        try file.remove(call.captureID)
        XCTAssertEqual(try file.readOldestFirst(), [])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), [])
    }

    func testInboxTextIsKeptPerItemInItsOwnFileAndUnchangedTextIsNotKept() throws {
        let inbox = InboxDraftFile(databaseURL: folder.appendingPathComponent("core.sqlite"))
        func typed(_ id: String, _ task: String, _ title: String) -> InboxDraft {
            InboxDraft(keptID: id, taskID: task, title: title, note: "Note", openedTitle: "Opened", openedNote: "Note")
        }
        try file.keep(call)
        try inbox.keep(typed("1", "task-a", "Typed a")); try inbox.keep(typed("2", "task-b", "Typed b"))
        XCTAssertEqual(try inbox.readOldestFirst(), [typed("1", "task-a", "Typed a"), typed("2", "task-b", "Typed b")])
        try inbox.keep(typed("1", "task-a", "Opened"))
        XCTAssertEqual(try inbox.readOldestFirst(), [typed("2", "task-b", "Typed b")], "Text put back as it was is not kept")
        XCTAssertEqual(try file.readOldestFirst(), [call])
    }

    func testAnEmptyFieldRemovesTheOlderText() throws {
        try file.keep(call)
        try file.keep(CaptureDraft(captureID: call.captureID, text: " \n", note: ""))
        XCTAssertEqual(try file.readOldestFirst(), [])
    }

    func testANewTextNeverReplacesTheTextOfAnotherAddTask() throws {
        try file.keep(call); try file.keep(linked)
        XCTAssertEqual(try file.readOldestFirst(), [call, linked])
        let longer = CaptureDraft(captureID: call.captureID, text: "Call the bank today", note: "")
        try file.keep(longer)
        XCTAssertEqual(try file.readOldestFirst(), [longer, linked], "The same Add Task keeps its place")
        try file.remove("capture-3")
        XCTAssertEqual(try file.readOldestFirst(), [longer, linked])
        try file.remove(call.captureID)
        XCTAssertEqual(try file.readOldestFirst(), [linked])
    }

    func testAFileWithOneTextFromAnEarlierBuildStillOpens() throws {
        try JSONEncoder().encode(call).write(to: file.url)
        XCTAssertEqual(try file.readOldestFirst(), [call])
        try file.keep(linked)
        XCTAssertEqual(try file.readOldestFirst(), [call, linked])
    }

    func testADamagedFileIsSetAsideAndNotDeleted() throws {
        let damaged = Data("{\"text\":".utf8)
        try damaged.write(to: file.url)
        XCTAssertThrowsError(try file.readOldestFirst())
        XCTAssertEqual(try file.readOldestFirst(), [], "The next start is not stopped by the damaged file")
        XCTAssertEqual(try Data(contentsOf: file.damagedURL), damaged)
    }

    func testADamagedFileDoesNotStopNewTextFromBeingKept() throws {
        let damaged = Data("{\"text\":".utf8)
        try damaged.write(to: file.url)
        try file.keep(call)
        XCTAssertEqual(try file.readOldestFirst(), [call])
        XCTAssertEqual(try Data(contentsOf: file.damagedURL), damaged)
    }
}
