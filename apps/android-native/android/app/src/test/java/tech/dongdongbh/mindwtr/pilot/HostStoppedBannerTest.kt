package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class HostStoppedBannerTest {
    private fun loadLabels() = Labels.load(JSONObject().put("language", "de").put("missing", JSONArray()).put("strings", JSONObject()
        .put("common.appStopped", "Mindwtr reagiert nicht mehr.").put("common.restart", "Neu starten").put("common.retry", "Erneut versuchen")
        .put("settings.feedback.actionFailed", "Aktion fehlgeschlagen.")),
        reportLoaded = {})

    @Test fun aStoppedHostShowsTheTranslatedStopMessageWithRestartInsteadOfTheRawError() {
        loadLabels()
        val shown = shownFailure("Core host stopped: captureSubmit did not end after its deadline", hostStopped = true)
        assertEquals("Mindwtr reagiert nicht mehr.", shown.message)
        assertTrue("Restart replaces Try again", shown.restart)
        assertEquals("Neu starten", Labels.loadedOr("common.restart", RESTART_ENGLISH))
    }

    @Test fun aHostThatStoppedBeforeItsLabelsLoadedShowsTheEnglishStopMessageInsteadOfARawKey() {
        Labels.load(JSONObject().put("language", "en").put("missing", JSONArray()).put("strings", JSONObject()), reportLoaded = {})
        val shown = shownFailure("Core host stopped: boot did not end after its deadline", hostStopped = true)
        assertEquals(STOPPED_ENGLISH, shown.message)
        assertTrue(shown.restart)
        assertEquals(RESTART_ENGLISH, Labels.loadedOr("common.restart", RESTART_ENGLISH))
    }

    @Test fun aRunningHostShowsATranslatedErrorWithItsOwnAction() {
        loadLabels()
        val shown = shownFailure("SAVE_FAILED: disk full", hostStopped = false)
        assertEquals("Aktion fehlgeschlagen. (disk full)", shown.message)
        assertFalse(shown.restart)
    }
}
