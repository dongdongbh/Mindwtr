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
}
