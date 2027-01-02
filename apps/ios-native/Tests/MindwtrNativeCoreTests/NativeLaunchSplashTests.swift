import XCTest
@testable import MindwtrNativeCore

final class NativeLaunchSplashTests: XCTestCase {
    func testAFastStartWaitsOnlyForTheRestOfTheMinimum() {
        XCTAssertEqual(NativeLaunchSplash.hold(shownFor: .zero, opensTarget: false), .milliseconds(500))
        XCTAssertEqual(NativeLaunchSplash.hold(shownFor: .milliseconds(320), opensTarget: false), .milliseconds(180))
    }

    func testASlowStartNeverWaits() {
        XCTAssertEqual(NativeLaunchSplash.hold(shownFor: .milliseconds(500), opensTarget: false), .zero)
        XCTAssertEqual(NativeLaunchSplash.hold(shownFor: .seconds(9), opensTarget: false), .zero)
    }

    func testALinkANotificationOrAShortcutNeverWaits() {
        XCTAssertEqual(NativeLaunchSplash.hold(shownFor: .zero, opensTarget: true), .zero)
    }
}
