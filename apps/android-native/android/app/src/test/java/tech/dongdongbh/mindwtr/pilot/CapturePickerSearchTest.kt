package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CapturePickerSearchTest {
    private val draft = CaptureDraft("session", "Fence", JSONObject(), JSONObject())

    private fun CaptureDraft.searching(query: String) = copy(picker = JSONObject().put("kind", "project").put("query", query)).reading()
    private fun CaptureDraft.answered() = copy(requests = requests.drop(1))

    @Test fun aLetterTypedWhileTheAnswerIsOnItsWayIsSearchedNext() {
        val asked = draft.searching("560")
        val typed = asked.searching("5600")
        assertEquals(1, typed.answered().readingIfChangedSince(asked).requests.size)
    }

    @Test fun aPickerOpenedWhileTheAnswerIsOnItsWayIsReadNext() {
        val asked = draft.reading()
        assertEquals(1, asked.searching("").answered().readingIfChangedSince(asked).requests.size)
    }

    @Test fun anUnchangedSearchIsNotReadAgain() {
        val asked = draft.searching("5600")
        assertEquals(0, asked.answered().readingIfChangedSince(asked).requests.size)
    }
}
