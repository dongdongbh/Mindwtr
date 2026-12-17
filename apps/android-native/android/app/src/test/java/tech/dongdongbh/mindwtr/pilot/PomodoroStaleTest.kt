package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class PomodoroStaleTest {
    private val stale = "STALE_REVISION: Pomodoro preparation is no longer current"

    @Test fun aStalePreparationRetriesBeforeAnyoneSeesIt() {
        for (attempt in 0 until POMODORO_STALE_RETRIES) {
            assertEquals(PomodoroStale.Retry, pomodoroStale(stale, answer = true, attempt = attempt))
            assertEquals(PomodoroStale.Retry, pomodoroStale(stale, answer = false, attempt = attempt))
        }
        assertEquals(PomodoroStale.Retry, pomodoroStale("NOT_READY: Pomodoro presentation waits for saved data", answer = false, attempt = 0))
    }

    @Test fun aTransitionNobodyWaitsOnThatStaysStaleWaitsQuietlyForTheNextRead() {
        assertEquals(PomodoroStale.Defer, pomodoroStale(stale, answer = false, attempt = POMODORO_STALE_RETRIES))
    }

    @Test fun aTapOrALoadingPanelThatStaysStaleIsReported() {
        assertEquals(PomodoroStale.Report, pomodoroStale(stale, answer = true, attempt = POMODORO_STALE_RETRIES))
    }

    @Test fun otherFailuresAreNotRetried() {
        for (message in listOf(null, "Pomodoro transition could not be proven", "SAVE_FAILED: disk", "INVALID_INPUT: Invalid Pomodoro transport")) {
            assertNull(message, pomodoroStale(message, answer = true, attempt = 0))
        }
    }
}
