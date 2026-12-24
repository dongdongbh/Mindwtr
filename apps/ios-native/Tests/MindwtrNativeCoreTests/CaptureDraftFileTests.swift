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

    func testTypedTextIsReadBackAndRemovedAfterSaveOrClose() throws {
        XCTAssertNil(try file.read())
        let draft = CaptureDraft(captureID: "capture-1", text: "Call the bank", note: "Ask about the fee")
        try file.keep(draft)
        XCTAssertEqual(try file.read(), draft)
        try file.keep(nil)
        XCTAssertNil(try file.read())
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), [])
    }

    func testAnEmptyFieldRemovesTheOlderText() throws {
        try file.keep(CaptureDraft(captureID: "capture-1", text: "Call the bank", note: ""))
        try file.keep(CaptureDraft(captureID: "capture-1", text: " \n", note: ""))
        XCTAssertNil(try file.read())
    }

    func testADamagedFileIsSetAsideAndNotDeleted() throws {
        let damaged = Data("{\"text\":".utf8)
        try damaged.write(to: file.url)
        XCTAssertThrowsError(try file.read())
        XCTAssertNil(try file.read(), "The next start is not stopped by the damaged file")
        XCTAssertEqual(try Data(contentsOf: file.damagedURL), damaged)
    }
}
