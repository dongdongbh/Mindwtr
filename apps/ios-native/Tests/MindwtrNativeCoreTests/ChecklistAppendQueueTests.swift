import XCTest
@testable import MindwtrNativeCore

final class ChecklistAppendQueueTests: XCTestCase {
    func testItemsSubmittedWhileOneIsSavingAreSentInOrder() {
        var queue = ChecklistAppendQueue()
        XCTAssertTrue(queue.submit("milk")); XCTAssertEqual(queue.take(), "milk")
        XCTAssertTrue(queue.submit("eggs")); XCTAssertTrue(queue.submit("bread"))
        XCTAssertEqual(queue.take(), "eggs"); XCTAssertEqual(queue.take(), "bread"); XCTAssertNil(queue.take())
        XCTAssertTrue(queue.isEmpty)
    }

    func testABlankItemIsNotQueued() {
        var queue = ChecklistAppendQueue()
        XCTAssertFalse(queue.submit("  ")); XCTAssertTrue(queue.isEmpty)
    }

    func testARefusedItemComesBackToAnEmptyFieldOnly() {
        var queue = ChecklistAppendQueue()
        queue.refuse("milk")
        XCTAssertEqual(queue.field(showing: "egg"), "egg"); XCTAssertEqual(queue.unsaved, ["milk"])
        XCTAssertEqual(queue.field(showing: ""), "milk"); XCTAssertTrue(queue.isEmpty)
        XCTAssertEqual(queue.field(showing: ""), "")
    }

    func testItemsThatWaitForARefusedTaskComeBackInOrderAndAreNotSentAgain() {
        var queue = ChecklistAppendQueue()
        queue.refuse("milk"); _ = queue.submit("eggs"); _ = queue.submit("bread")
        queue.refuseWaiting()
        XCTAssertNil(queue.take())
        XCTAssertEqual(queue.refused, ["milk", "eggs", "bread"])
    }

    func testSaveSendsRefusedItemsBeforeLaterOnes() {
        var queue = ChecklistAppendQueue()
        queue.refuse("milk"); _ = queue.submit("eggs"); queue.sendRefusedAgain()
        XCTAssertEqual(queue.waiting, ["milk", "eggs"]); XCTAssertTrue(queue.refused.isEmpty)
    }

    func testUnsavedItemsSurviveInTheSavedDraftText() {
        var queue = ChecklistAppendQueue()
        queue.refuse("milk"); _ = queue.submit("eggs")
        let saved = ChecklistAppendQueue.savedText(queue: queue, typed: "bre")
        let restored = ChecklistAppendQueue.restore(savedText: saved)
        XCTAssertEqual(restored.queue.waiting, ["milk", "eggs"]); XCTAssertEqual(restored.typed, "bre")
        XCTAssertEqual(ChecklistAppendQueue.savedText(queue: ChecklistAppendQueue(), typed: "tea"), "tea")
        XCTAssertTrue(ChecklistAppendQueue.restore(savedText: "tea").queue.isEmpty)
        XCTAssertEqual(ChecklistAppendQueue.restore(savedText: "").typed, "")
    }
}
