import XCTest
@testable import MindwtrNativeCore

final class ChecklistTickQueueTests: XCTestCase {
    private let first = ChecklistTick(itemID: "a", completed: true), second = ChecklistTick(itemID: "b", completed: true)

    func testTicksWaitInOrderAndShowUntilTheChecklistIsReadAgain() {
        var queue = ChecklistTickQueue()
        queue.submit(first); queue.submit(second)
        XCTAssertEqual(queue.take(), first)
        XCTAssertEqual(queue.completed("a"), true); XCTAssertEqual(queue.completed("b"), true); XCTAssertNil(queue.completed("c"))
        queue.checklistRead()
        XCTAssertNil(queue.completed("a")); XCTAssertEqual(queue.completed("b"), true)
        XCTAssertEqual(queue.take(), second); XCTAssertNil(queue.take())
        queue.checklistRead(); XCTAssertTrue(queue.isEmpty)
    }

    func testTheLastTapOnAnItemWins() {
        var queue = ChecklistTickQueue()
        queue.submit(first); XCTAssertEqual(queue.take(), first)
        queue.submit(ChecklistTick(itemID: "a", completed: false))
        XCTAssertEqual(queue.completed("a"), false)
        queue.submit(first)
        XCTAssertEqual(queue.waiting, [first])
    }

    func testARefusedTickStopsShowingAndLeavesTheOthers() {
        var queue = ChecklistTickQueue()
        queue.submit(first); queue.submit(second)
        XCTAssertEqual(queue.take(), first); queue.refuse(first)
        XCTAssertNil(queue.completed("a")); XCTAssertEqual(queue.waiting, [second])
        queue.refuseWaiting(); XCTAssertTrue(queue.isEmpty)
    }

    func testItemsWithLookAlikeIDsStayApart() {
        var queue = ChecklistTickQueue()
        queue.submit(ChecklistTick(itemID: "\u{e9}", completed: true))
        XCTAssertNil(queue.completed("e\u{301}"))
    }
}
