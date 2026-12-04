import XCTest
@testable import MindwtrNativeCore

final class NativeFocusOnlyFoldTests: XCTestCase {
    private func section(_ key: String, keepsOpen: Bool? = nil) -> [String: Any] {
        var section: [String: Any] = ["key": key, "total": 1]
        if let keepsOpen { section["keepsOpen"] = keepsOpen }
        return section
    }

    func testFocusOnlyKeepsTodayOpenWhileItHoldsOverdueOrDueTodayWork() {
        let folded = NativeFocusOnlyFold.toggledFocusOnly(false)
        XCTAssertTrue(folded.focusOnly)
        XCTAssertEqual(folded.collapsed, ["schedule", "next", "upcoming", "reviewDue", "reviewProjects"])
        XCTAssertTrue(NativeFocusOnlyFold.shows("focus", keepsOpen: false, collapsed: folded.collapsed, focusOnly: true))
        XCTAssertTrue(NativeFocusOnlyFold.shows("schedule", keepsOpen: true, collapsed: folded.collapsed, focusOnly: true))
        XCTAssertFalse(NativeFocusOnlyFold.shows("schedule", keepsOpen: false, collapsed: folded.collapsed, focusOnly: true))
        XCTAssertFalse(NativeFocusOnlyFold.shows("next", keepsOpen: false, collapsed: folded.collapsed, focusOnly: true))
    }

    func testTheSecondTapOpensEverySectionAgain() {
        let unfolded = NativeFocusOnlyFold.toggledFocusOnly(true)
        XCTAssertFalse(unfolded.focusOnly)
        XCTAssertEqual(unfolded.collapsed, [])
    }

    func testAHeaderTapClosesTodayEvenWhileFocusOnlyKeepsItOpenAndLeavesTheOtherSectionsAsShown() {
        let folded = NativeFocusOnlyFold.toggledFocusOnly(false)
        let shown = NativeFocusOnlyFold.shown(sections: [section("focus"), section("schedule", keepsOpen: true),
                                                         section("reviewDue", keepsOpen: true), section("next")],
                                              collapsed: folded.collapsed, focusOnly: true)
        XCTAssertEqual(shown, ["focus": true, "schedule": true, "reviewDue": true, "next": false, "reviewProjects": false])
        let closed = NativeFocusOnlyFold.toggledSection("schedule", shown: shown, collapsed: folded.collapsed)
        XCTAssertTrue(closed.contains("schedule"))
        XCTAssertFalse(closed.contains("reviewDue"))
        XCTAssertTrue(closed.contains("next"))
        XCTAssertFalse(closed.contains("focus"))
    }

    func testAMissingFlagIsReadAsNotKeptOpen() {
        XCTAssertEqual(NativeFocusOnlyFold.shown(sections: [section("schedule")], collapsed: ["schedule"], focusOnly: true)["schedule"], false)
    }
}
