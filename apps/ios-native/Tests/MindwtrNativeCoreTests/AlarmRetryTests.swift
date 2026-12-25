import XCTest
@testable import MindwtrNativeCore

final class AlarmRetryTests: XCTestCase {
    private func owed(reminders: Bool = false, pomodoro: Bool = false) -> AlarmLeaveCheck {
        AlarmLeaveCheck(remindersWake: 1, remindersConfirmed: reminders ? 0 : 1, pomodoroWake: 1, pomodoroConfirmed: pomodoro ? 0 : 1)
    }

    func testARefusedCheckTriesThreeTimesAndThenStops() {
        var retry = AlarmRetry()
        XCTAssertEqual((0..<6).map { _ in retry.settle(wake: [4, 4], owed: owed(reminders: true), waiting: false).delayMs },
                       [2_000, 10_000, 30_000, nil, nil, nil])
    }

    func testANewWakeStartsTheTriesAgain() {
        var retry = AlarmRetry()
        for _ in 0..<4 { _ = retry.settle(wake: [4, 4], owed: owed(reminders: true), waiting: false) }
        XCTAssertEqual(retry.settle(wake: [5, 4], owed: owed(reminders: true), waiting: false).delayMs, 2_000)
        XCTAssertEqual(retry.settle(wake: [5, 5], owed: owed(reminders: true), waiting: false).delayMs, 2_000)
    }

    func testAConfirmedCheckNeedsNoTryAndSaysNothing() {
        var retry = AlarmRetry()
        XCTAssertEqual(retry.settle(wake: [4, 4], owed: owed(), waiting: false), .init(confirmed: nil, attempt: 0, delayMs: nil))
    }

    func testALaterTryNamesTheAlarmsItConfirmedOnce() {
        var retry = AlarmRetry()
        _ = retry.settle(wake: [4, 4], owed: owed(reminders: true, pomodoro: true), waiting: false)
        XCTAssertEqual(retry.settle(wake: [4, 4], owed: owed(pomodoro: true), waiting: false), .init(confirmed: "reminders", attempt: 1, delayMs: 10_000))
        XCTAssertEqual(retry.settle(wake: [4, 4], owed: owed(), waiting: false), .init(confirmed: "pomodoro", attempt: 2, delayMs: nil))
        XCTAssertNil(retry.settle(wake: [4, 4], owed: owed(), waiting: false).confirmed)
    }

    func testAnOrdinaryWakeThatConfirmsIsNotALaterTry() {
        var retry = AlarmRetry()
        _ = retry.settle(wake: [4, 4], owed: owed(reminders: true), waiting: false)
        XCTAssertNil(retry.settle(wake: [5, 4], owed: owed(), waiting: false).confirmed)
        _ = retry.settle(wake: [6, 4], owed: owed(reminders: true), waiting: false)
        retry.carry(from: [6, 4], to: [7, 4])
        XCTAssertNil(retry.settle(wake: [7, 4], owed: owed(), waiting: true).confirmed)
    }

    func testWorkThatChangesNoAlarmDoesNotStartTheTriesAgain() {
        var retry = AlarmRetry(), delays: [UInt64?] = []
        for ticket in UInt64(4)..<10 {
            delays.append(retry.settle(wake: [ticket, 4], owed: owed(reminders: true), waiting: false).delayMs)
            retry.carry(from: [ticket, 4], to: [ticket + 1, 4])
        }
        XCTAssertEqual(delays, [2_000, 10_000, 30_000, nil, nil, nil])
    }

    func testAnOrdinaryCheckWhileATryWaitsUsesUpNoTry() {
        var retry = AlarmRetry()
        _ = retry.settle(wake: [4, 4], owed: owed(reminders: true), waiting: false)
        retry.carry(from: [4, 4], to: [4, 5])
        XCTAssertTrue(retry.belongs(to: [4, 5]))
        XCTAssertNil(retry.settle(wake: [4, 5], owed: owed(reminders: true), waiting: true).delayMs)
        XCTAssertEqual(retry.settle(wake: [4, 5], owed: owed(reminders: true), waiting: false).delayMs, 10_000)
    }

    func testAfterAConfirmedCheckTheNextRefusalHasAllTriesAgain() {
        var retry = AlarmRetry()
        for _ in 0..<3 { _ = retry.settle(wake: [4, 4], owed: owed(reminders: true), waiting: false) }
        _ = retry.settle(wake: [4, 4], owed: owed(), waiting: false)
        retry.carry(from: [4, 4], to: [5, 4])
        XCTAssertEqual(retry.settle(wake: [5, 4], owed: owed(reminders: true), waiting: false).delayMs, 2_000)
    }
}
