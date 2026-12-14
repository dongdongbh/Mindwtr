import XCTest
@testable import MindwtrNativeCore

final class NativeHeldTapTests: XCTestCase {
    private let start = ContinuousClock.now

    func testHeldTapRunsOnceInItsOwnContextBeforeItExpires() {
        var tap = NativeHeldTap<String, String>()
        tap.hold("open focus", context: "inbox", now: start, replaying: nil)
        XCTAssertEqual(tap.take(context: "inbox", now: start + .milliseconds(400))?.action, "open focus")
        XCTAssertNil(tap.take(context: "inbox", now: start + .milliseconds(450)))
        XCTAssertFalse(tap.isHolding)
    }

    func testLatestTapReplacesAnEarlierOne() {
        var tap = NativeHeldTap<String, String>()
        tap.hold("open focus", context: "inbox", now: start, replaying: nil)
        tap.hold("open menu", context: "inbox", now: start + .milliseconds(50), replaying: nil)
        XCTAssertEqual(tap.take(context: "inbox", now: start + .milliseconds(100))?.action, "open menu")
    }

    func testTapHeldThroughAVisibleBusySpellRunsWhenTheWorkEnds() {
        var tap = NativeHeldTap<String, String>()
        tap.hold("open menu", context: "inbox", now: start, replaying: nil)
        XCTAssertEqual(tap.take(context: "inbox", now: start + .milliseconds(2_500))?.action, "open menu")
    }

    func testTapIsDroppedAfterThreeSecondsOrWhenTheContextChanged() {
        var late = NativeHeldTap<String, String>()
        late.hold("open focus", context: "inbox", now: start, replaying: nil)
        XCTAssertNil(late.take(context: "inbox", now: start + .seconds(3)))
        XCTAssertFalse(late.isHolding)

        var moved = NativeHeldTap<String, String>()
        moved.hold("open focus", context: "inbox", now: start, replaying: nil)
        XCTAssertNil(moved.take(context: "inbox+sheet", now: start + .milliseconds(10)))
        XCTAssertFalse(moved.isHolding)
    }

    func testAReplayHeldAgainKeepsItsFirstTimeAndContext() throws {
        var tap = NativeHeldTap<String, String>()
        tap.hold("open focus", context: "inbox", now: start, replaying: nil)
        let replay = try XCTUnwrap(tap.take(context: "inbox", now: start + .milliseconds(600)))
        tap.hold(replay.action, context: "other", now: start + .milliseconds(700), replaying: replay.origin)
        XCTAssertEqual(tap.take(context: "inbox", now: start + .milliseconds(900))?.action, "open focus")
        tap.hold(replay.action, context: "inbox", now: start + .milliseconds(2_950), replaying: replay.origin)
        XCTAssertNil(tap.take(context: "inbox", now: start + .milliseconds(3_050)))
    }

    func testNavigationRunsAtOnceWhileOnlyAReadIsBusy() {
        XCTAssertEqual(NativeTapPolicy.decide(navigation: true, busy: true, busyReadsOnly: true, leavesUnsavedEdit: false), .navigateNow)
        XCTAssertEqual(NativeTapPolicy.decide(navigation: true, busy: false, busyReadsOnly: false, leavesUnsavedEdit: false), .run)
    }

    func testWritesAndUnsafeNavigationAreHeldWhileBusy() {
        XCTAssertEqual(NativeTapPolicy.decide(navigation: false, busy: true, busyReadsOnly: true, leavesUnsavedEdit: false), .hold)
        XCTAssertEqual(NativeTapPolicy.decide(navigation: true, busy: true, busyReadsOnly: false, leavesUnsavedEdit: false), .hold)
        XCTAssertEqual(NativeTapPolicy.decide(navigation: true, busy: true, busyReadsOnly: true, leavesUnsavedEdit: true), .hold)
        XCTAssertEqual(NativeTapPolicy.decide(navigation: false, busy: false, busyReadsOnly: false, leavesUnsavedEdit: true), .run)
    }
}
