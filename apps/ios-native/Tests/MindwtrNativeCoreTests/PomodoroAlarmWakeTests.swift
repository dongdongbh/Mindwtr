import XCTest
@testable import MindwtrNativeCore

final class PomodoroAlarmWakeTests: XCTestCase {
    private let running: [String: Any] = ["kind": "ready", "visible": true, "sessionID": "6f1c1f9e-5d1a-4d36-9a52-7b0b3a0d2e11",
        "generation": 4, "phase": "focus", "isRunning": true, "phaseEndsAtMs": 1_800_000_000_000, "needsReconcile": false,
        "completionAlert": true, "clock": "24:59"]

    private func wake(_ panel: [String: Any], confirmed: [String: Any]?, lastWakeConfirmed: Bool = true) -> Bool {
        PomodoroAlarmWake.afterQuietWork(panelKind: panel["kind"] as? String ?? "", visible: panel["visible"] as? Bool == true,
            timerRunning: panel["isRunning"] as? Bool == true, timer: PomodoroAlarmWake.timer(panel),
            confirmedTimer: confirmed.map(PomodoroAlarmWake.timer), lastWakeConfirmed: lastWakeConfirmed)
    }

    func testIdleTimerSkipsTheAlarmCheckAfterOrdinaryWork() {
        var paused = running; paused["isRunning"] = false
        XCTAssertFalse(wake(paused, confirmed: paused))
        var hidden = paused; hidden["visible"] = false
        XCTAssertFalse(wake(hidden, confirmed: hidden))
        let uninitialized: [String: Any] = ["kind": "uninitialized", "visible": false, "completionAlert": true]
        XCTAssertFalse(wake(uninitialized, confirmed: uninitialized))
    }

    func testStoppedTimerChecksItsAlarmWhenTheTimerChangedSinceTheConfirmedCheck() {
        var paused = running; paused["isRunning"] = false
        XCTAssertTrue(wake(paused, confirmed: running))
        var reset = paused; reset["phaseEndsAtMs"] = nil; reset["generation"] = 6
        XCTAssertTrue(wake(reset, confirmed: running))
        let uninitialized: [String: Any] = ["kind": "uninitialized", "visible": false, "completionAlert": true]
        XCTAssertTrue(wake(uninitialized, confirmed: nil))
    }

    func testUnchangedRunningTimerSkipsTheConfirmedAlarmCheckAfterOrdinaryWork() {
        var later = running; later["clock"] = "12:00"; later["completedToday"] = 3
        XCTAssertFalse(wake(running, confirmed: running))
        XCTAssertFalse(wake(later, confirmed: running))
    }

    func testRunningTimerChecksItsAlarmWhenAnyTimerFieldChanged() {
        let changes: [(String, Any)] = [("phase", "break"), ("phaseEndsAtMs", 1_800_000_300_000),
            ("sessionID", "0b5e9c1e-2f7c-4f0e-8d3a-1c2b3a4d5e6f"), ("generation", 5), ("needsReconcile", true),
            ("completionAlert", false), ("kind", "corrupt")]
        for (field, value) in changes {
            var changed = running; changed[field] = value
            XCTAssertTrue(wake(changed, confirmed: running), field)
        }
        var paused = running; paused["isRunning"] = false
        XCTAssertFalse(wake(paused, confirmed: paused))
        XCTAssertTrue(wake(running, confirmed: paused))
    }

    func testRunningTimerChecksItsAlarmWhenUnconfirmedHiddenOrNeverConfirmed() {
        XCTAssertTrue(wake(running, confirmed: running, lastWakeConfirmed: false))
        var hidden = running; hidden["visible"] = false
        XCTAssertTrue(wake(hidden, confirmed: hidden))
        XCTAssertTrue(wake(running, confirmed: nil))
    }

    func testUnconfirmedOrUnreadStateStillChecks() {
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "ready", visible: true, timerRunning: false, timer: "a",
                                                       confirmedTimer: "a", lastWakeConfirmed: false))
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "", visible: true, timerRunning: false, timer: "a",
                                                       confirmedTimer: "a", lastWakeConfirmed: true))
        XCTAssertTrue(PomodoroAlarmWake.afterQuietWork(panelKind: "corrupt", visible: true, timerRunning: false, timer: "a",
                                                       confirmedTimer: "a", lastWakeConfirmed: true))
    }
}
