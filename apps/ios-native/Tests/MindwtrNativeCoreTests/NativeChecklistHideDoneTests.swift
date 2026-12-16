import XCTest
@testable import MindwtrNativeCore

final class NativeChecklistHideDoneTests: XCTestCase {
    private let items: [(id: String, done: Bool)] = [("a", true), ("b", false), ("c", true), ("d", false)]

    private var viewEntries: [[String: Any]] {
        items.enumerated().map { index, item in ["index": index, "id": item.id, "title": item.id.uppercased(), "completed": item.done] }
    }

    private var checklist: [[String: Any]] {
        items.map { ["id": $0.id, "title": $0.id.uppercased(), "isCompleted": $0.done] }
    }

    func testHidingDoneKeepsOnlyOpenItemsInOrder() {
        XCTAssertEqual(NativeChecklistHideDone.visible(viewEntries, hideDone: true).map { $0["id"] as? String }, ["b", "d"])
        XCTAssertEqual(NativeChecklistHideDone.visible(viewEntries, hideDone: false).map { $0["id"] as? String }, ["a", "b", "c", "d"])
    }

    func testTickingTheSecondVisibleItemAddressesThatItemInTheFullList() {
        let second = NativeChecklistHideDone.visible(viewEntries, hideDone: true)[1]
        XCTAssertEqual(second["index"] as? Int, 3)
        XCTAssertEqual(second["id"] as? String, "d")
    }

    func testDoneCountCountsTheFullChecklist() {
        XCTAssertEqual(NativeChecklistHideDone.doneCount(checklist), 2)
        XCTAssertEqual(NativeChecklistHideDone.doneCount(checklist.map { var item = $0; item["isCompleted"] = true; return item }), 4)
        XCTAssertEqual(NativeChecklistHideDone.doneCount([]), 0)
    }

    func testAllDoneAndHiddenLeavesNoVisibleItems() {
        let done = viewEntries.map { var entry = $0; entry["completed"] = true; return entry }
        XCTAssertTrue(NativeChecklistHideDone.visible(done, hideDone: true).isEmpty)
    }

    func testTheHideDoneChoiceUsesItsOwnDeviceKey() {
        XCTAssertEqual(NativeChecklistHideDone.preferenceKey, "mindwtr:view:checklist:hide-done:v1")
    }
}
