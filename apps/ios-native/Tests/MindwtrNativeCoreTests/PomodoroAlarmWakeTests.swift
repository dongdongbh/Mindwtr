import XCTest
@testable import MindwtrNativeCore

final class PomodoroAlarmWakeTests: XCTestCase {
    func testIdleTimerSkipsTheAlarmCheckAfterOrdinaryWork() {
        XCTAssertFalse(PomodoroAlarmWake.afterQuietWork(panelKind: "ready", timerRunning: false, lastWakeConfirmed: true))
        XCTAssertFalse(PomodoroAlarmWake.afterQuietWork(panelKind: "uninitialized", timerRunning: false, lastWakeConfirmed: true))
    }

    func testRunningTimerStillChecksItsAlarmAfterOrdinaryWork() {
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "ready", timerRunning: true, lastWakeConfirmed: true))
    }

    func testUnconfirmedOrUnreadStateStillChecks() {
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "ready", timerRunning: false, lastWakeConfirmed: false))
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "", timerRunning: false, lastWakeConfirmed: true))
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "corrupt", timerRunning: false, lastWakeConfirmed: true))
    }
}
