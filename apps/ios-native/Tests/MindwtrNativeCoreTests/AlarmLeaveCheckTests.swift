import XCTest
@testable import MindwtrNativeCore

final class AlarmLeaveCheckTests: XCTestCase {
    private func check(_ remindersWake: UInt64, _ remindersConfirmed: UInt64, _ pomodoroWake: UInt64, _ pomodoroConfirmed: UInt64) -> AlarmLeaveCheck {
        AlarmLeaveCheck(remindersWake: remindersWake, remindersConfirmed: remindersConfirmed,
                        pomodoroWake: pomodoroWake, pomodoroConfirmed: pomodoroConfirmed)
    }

    func testLeavingWithEverythingConfirmedOwesNothing() {
        XCTAssertFalse(check(4, 4, 7, 7).owed)
    }

    func testATaskChangeSinceTheLastConfirmedCheckOwesOnlyTheReminderCheck() {
        let owed = check(5, 4, 7, 7)
        XCTAssertTrue(owed.owed); XCTAssertTrue(owed.reminders); XCTAssertFalse(owed.pomodoro)
    }

    func testATimerChangeSinceTheLastConfirmedCheckOwesOnlyThePomodoroCheck() {
        let owed = check(4, 4, 8, 7)
        XCTAssertTrue(owed.owed); XCTAssertFalse(owed.reminders); XCTAssertTrue(owed.pomodoro)
    }

    func testARefusedCheckTriesAgainWithinTheBackgroundTimeAndThenStops() {
        let delays = (1...12).compactMap(AlarmLeaveCheck.retryDelayMs)
        XCTAssertEqual(delays.count, 12)
        XCTAssertEqual(Array(delays.prefix(5)), [250, 500, 750, 1_000, 1_000])
        XCTAssertLessThan(delays.reduce(0, +), 15_000)
        XCTAssertNil(AlarmLeaveCheck.retryDelayMs(after: 13))
        XCTAssertNil(AlarmLeaveCheck.retryDelayMs(after: 0))
    }
}
