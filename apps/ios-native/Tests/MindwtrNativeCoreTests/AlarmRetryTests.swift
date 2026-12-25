import XCTest
@testable import MindwtrNativeCore

final class AlarmRetryTests: XCTestCase {
    private func owed(reminders: Bool = false, pomodoro: Bool = false) -> AlarmLeaveCheck {
        AlarmLeaveCheck(remindersWake: 1, remindersConfirmed: reminders ? 0 : 1, pomodoroWake: 1, pomodoroConfirmed: pomodoro ? 0 : 1)
    }

    func testARefusedCheckTriesThreeTimesAndThenStops() {
        var retry = AlarmRetry()
        XCTAssertEqual((0..<6).map { _ in retry.settle(wake: [4, 4], owed: owed(reminders: true)).delayMs },
                       [2_000, 10_000, 30_000, nil, nil, nil])
    }

    func testANewWakeStartsTheTriesAgain() {
        var retry = AlarmRetry()
        for _ in 0..<4 { _ = retry.settle(wake: [4, 4], owed: owed(reminders: true)) }
        XCTAssertEqual(retry.settle(wake: [5, 4], owed: owed(reminders: true)).delayMs, 2_000)
        XCTAssertEqual(retry.settle(wake: [5, 5], owed: owed(reminders: true)).delayMs, 2_000)
    }

    func testAConfirmedCheckNeedsNoTryAndSaysNothing() {
        var retry = AlarmRetry()
        XCTAssertEqual(retry.settle(wake: [4, 4], owed: owed()), .init(confirmed: nil, attempt: 0, delayMs: nil))
    }

    func testALaterTryNamesTheAlarmsItConfirmedOnce() {
        var retry = AlarmRetry()
        _ = retry.settle(wake: [4, 4], owed: owed(reminders: true, pomodoro: true))
        XCTAssertEqual(retry.settle(wake: [4, 4], owed: owed(pomodoro: true)), .init(confirmed: "reminders", attempt: 1, delayMs: 10_000))
        XCTAssertEqual(retry.settle(wake: [4, 4], owed: owed()), .init(confirmed: "pomodoro", attempt: 2, delayMs: nil))
        XCTAssertNil(retry.settle(wake: [4, 4], owed: owed()).confirmed)
    }

    func testAnOrdinaryWakeThatConfirmsIsNotALaterTry() {
        var retry = AlarmRetry()
        _ = retry.settle(wake: [4, 4], owed: owed(reminders: true))
        XCTAssertNil(retry.settle(wake: [5, 4], owed: owed()).confirmed)
    }
}
