import XCTest
@testable import MindwtrNativeCore

final class NativeTaskSettlePolicyTests: XCTestCase {
    func testNoOpenTaskOrACleanTaskBesideTheListIsReady() {
        XCTAssertEqual(NativeTaskSettlePolicy.step(nil), .ready)
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask()), .ready)
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(saveAttempted: true)), .ready)
    }

    func testUnsavedWorkIsSavedOnceAndARefusedSaveStops() {
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(holdsUnsavedWork: true)), .save)
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(holdsUnsavedWork: true, saveAttempted: true)), .refuse)
    }

    func testRunningWorkIsWaitedForBeforeTheDraftIsJudged() {
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(working: true)), .wait)
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(holdsUnsavedWork: true, working: true)), .wait)
        XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(holdsUnsavedWork: true, working: true, saveAttempted: true)), .wait)
    }

    func testAPendingDecisionOrATaskOverTheListNeverSaves() {
        for unsaved in [false, true] {
            for working in [false, true] {
                XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(holdsUnsavedWork: unsaved, working: working, needsDecision: true)), .refuse)
                XCTAssertEqual(NativeTaskSettlePolicy.step(NativeOpenTask(coversList: true, holdsUnsavedWork: unsaved, working: working)), .refuse)
            }
        }
    }

    func testListActionsRunInOrderAndOnlyTheNewestNavigationRunsLast() {
        var queue = NativeSettleQueue<String>()
        queue.setNavigation("open 3")
        queue.addListAction("done 5")
        queue.setNavigation("open 4")
        queue.addListAction("star 6")
        XCTAssertEqual([queue.next(), queue.next(), queue.next(), queue.next()],
                       ["done 5", "star 6", "open 4", nil])
    }

    func testANavigationHeldInTimeStillRunsAfterSlowListActions() {
        var queue = NativeSettleQueue<String>()
        let now = ContinuousClock.now
        queue.addListAction("done 5")
        queue.setNavigation("open 4", expires: now + .seconds(3))
        queue.dropExpiredNavigation(now: now + .seconds(2))
        XCTAssertEqual(queue.next(), "done 5")
        queue.dropExpiredNavigation(now: now + .seconds(9))
        XCTAssertEqual(queue.next(), "open 4")
    }

    func testAnExpiredNavigationIsDroppedAndAListActionNeverExpires() {
        var queue = NativeSettleQueue<String>()
        let now = ContinuousClock.now
        queue.addListAction("done 5")
        queue.setNavigation("open 4", expires: now + .seconds(3))
        queue.dropExpiredNavigation(now: now + .seconds(9))
        XCTAssertEqual(queue.next(), "done 5")
        XCTAssertNil(queue.next())
        queue.addListAction("done 6")
        queue.setNavigation("open 7")
        queue.removeAll()
        XCTAssertNil(queue.next())
    }
}
