package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import tech.dongdongbh.mindwtr.pilot.core.CoreRefusal


class ErrorMessageTest {
    private val german = "Aktion fehlgeschlagen. Versuche es erneut."

    private fun load(language: String, vararg strings: Pair<String, String>) = Labels.load(JSONObject().put("language", language)
        .put("missing", JSONArray()).put("strings", JSONObject(strings.toMap())), reportLoaded = {})

    private fun loadGerman() = load("de", "settings.feedback.actionFailed" to german, "task.linkNotFound" to "Aufgabe nicht gefunden")

    private fun assertShown(text: String, code: String?, raw: String) {
        val shown = errorMessage(raw)
        assertEquals(raw, text, shown.text)
        assertEquals(raw, code, shown.replacedCode)
    }

    @Test fun aCodedErrorShowsTheTranslatedMessageWithItsReason() {
        loadGerman()
        assertShown("$german (HTTP 507 Insufficient Storage)", "SAVE_FAILED", "SAVE_FAILED: HTTP 507 Insufficient Storage")
        assertShown("$german (first line)", "ACTION_FAILED", "ACTION_FAILED:  first line \nsecond line")
    }

    @Test fun aReasonThatIsAlreadyTranslatedShowsAsItIs() {
        loadGerman()
        assertShown("Aufgabe nicht gefunden", null, "TASK_NOT_FOUND: Aufgabe nicht gefunden")
        assertShown("Aufgabe nicht gefunden", null, "Aufgabe nicht gefunden")
    }

    @Test fun anErrorWithoutACodeShowsAsItIsOnlyInEnglish() {
        load("en", "settings.feedback.actionFailed" to "Couldn't complete this action. Try again.")
        assertShown("The server closed the connection", null, "The server closed the connection")
        assertShown("Couldn't complete this action. Try again. (disk full)", "SAVE_FAILED", "SAVE_FAILED: disk full")
        loadGerman()
        assertShown("$german (The server closed the connection)", "unknown", "The server closed the connection")
    }

    @Test fun aReasonThatIsLongOrHoldsAPathOrAnAddressStaysOut() {
        loadGerman()
        for (reason in listOf("cannot open /data/user/0/mindwtr.db", "C:\\mindwtr.db is locked", "no answer for someone@example.com", "x".repeat(161), " "))
            assertShown(german, "SAVE_FAILED", "SAVE_FAILED: $reason")
        assertShown("$german (${"x".repeat(160)})", "SAVE_FAILED", "SAVE_FAILED: ${"x".repeat(160)}")
        assertShown(german, "SAVE_FAILED", "SAVE_FAILED")
        assertShown(german, "unknown", "")
    }

    @Test fun aReasonThatSpeaksToTheProgrammerStaysOut() {
        loadGerman()
        assertShown(german, "INVALID_INPUT", "INVALID_INPUT: A request UUID, a task, its ticks and its new items are required")
        assertShown("Aufgabe nicht gefunden", null, "INVALID_INPUT: Aufgabe nicht gefunden")
    }

    @Test fun anErrorBeforeTheLabelsLoadShowsEnglishAndNeverAKey() {
        load("")
        assertShown("Couldn't complete this action. Try again. (disk full)", "SAVE_FAILED", "SAVE_FAILED: disk full")
        assertShown("no such column", null, "no such column")
    }

    @Test fun theSameCodeIsLoggedOncePerSecond() {
        var now = 10_000L
        val log = ReplacedErrorLog { now }
        assertEquals(listOf(true, false, true, true), listOf("SAVE_FAILED", "SAVE_FAILED", "STALE_REVISION", "SAVE_FAILED").map(log::due))
        now += 999
        assertEquals(false, log.due("SAVE_FAILED"))
        now += 1
        assertEquals(true, log.due("SAVE_FAILED"))
    }

    private fun assertShown(text: String, code: String?, failure: Throwable) {
        val shown = errorMessage(failure)
        assertEquals("$failure", text, shown.text)
        assertEquals("$failure", code, shown.replacedCode)
    }

    @Test fun aRefusalWithATextForTheUserShowsThatText() {
        loadGerman()
        for (code in listOf("STALE_REVISION", "INVALID_INPUT"))
            assertShown("Deutsche Worte / mit Zeichen", null, CoreRefusal("$code: English words", "Deutsche Worte / mit Zeichen"))
    }

    @Test fun aFailureWithoutATextForTheUserFollowsTheRuleForItsMessage() {
        loadGerman()
        assertShown("$german (English words)", "STALE_REVISION", CoreRefusal("STALE_REVISION: English words", null))
        assertShown(german, "INVALID_INPUT", CoreRefusal("INVALID_INPUT: English words", null))
        assertShown("$german (disk full)", "unknown", java.io.IOException("disk full"))
        assertShown(german, "unknown", NullPointerException())
    }
}
