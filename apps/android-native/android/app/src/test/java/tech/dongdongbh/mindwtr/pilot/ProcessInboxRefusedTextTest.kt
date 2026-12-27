package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProcessInboxRefusedTextTest {
    private val refusal = "INVALID_INPUT: too long"
    private val draft = JSONObject().put("title", "Call Bob").put("description", "Short note")
    private val view = JSONObject().put("taskId", "a").put("step", "decisions").put("draft", draft)

    private fun set(field: String, value: String) = JSONObject().put("edit", JSONObject().put("type", "set").put("field", field).put("value", value))
    private fun flow(vararg edits: JSONObject) = InboxProcessing("s", view, edits = edits.toList(), queued = "inboxSkip" to "")

    @Test fun onlyTheRefusedEditIsDropped() {
        val long = set("description", "Long note")
        val title = set("title", "Call Bob now")
        val token = JSONObject().put("edit", JSONObject().put("type", "toggleContext").put("value", "@home"))
        val after = flow(long, title, token).refused(long, refusal)
        assertEquals("the edits behind it still run in order", listOf(title, token), after.edits)
        assertNull("Skip does not save the shorter text", after.queued)
        assertEquals("Long note", after.shown("description", "Short note"))
        assertEquals("Call Bob", after.shown("title", "Call Bob"))
        assertEquals(refusal, after.refusal)
        assertTrue("Close asks", after.asksToLeave(null))
    }

    @Test fun refusedTextStaysUntilItsFieldIsAccepted() {
        val long = set("description", "Long note")
        val title = set("title", "Call Bob now")
        val fitting = set("description", "Fits")
        val refused = flow(long, title, fitting).refused(long, refusal)
        val other = refused.accepted(title, view)
        assertEquals("another field changes nothing", refusal, other.refusal)
        val fits = other.accepted(fitting, view)
        assertNull(fits.refusal)
        assertEquals("Fits", fits.shown("description", "Fits"))
        assertFalse(fits.asksToLeave(null))
        assertEquals(emptyList<JSONObject>(), fits.edits)
    }

    @Test fun aRefusedActionRowKeepsItsOwnText() {
        val row = JSONObject().put("edit", JSONObject().put("type", "setExtraAction").put("index", 1).put("value", "Long action"))
        val after = flow(row).refused(row, refusal)
        assertEquals("Long action", after.shown("action1", ""))
        assertEquals("", after.shown("action0", ""))
    }

    @Test fun aRefusedChoiceOrSearchHoldsNothingBack() {
        for (edit in listOf(set("projectSearch", "Long search"), set("tokenInput", "Long token"),
            JSONObject().put("edit", JSONObject().put("type", "selectProject").put("value", "gone")), JSONObject().put("reload", true))) {
            val after = flow(edit).refused(edit, refusal)
            assertNull(after.refusal)
            assertNull("the waiting answer is not sent with less than was chosen", after.queued)
            assertFalse(after.asksToLeave(null))
        }
    }

    @Test fun refusedTextSurvivesARestart() {
        val long = set("description", "Long note")
        val stored = JSONObject(flow(long).refused(long, refusal).state().toString())
        assertEquals("Long note", InboxProcessing.restore(stored).shown("description", "Short note"))
        assertEquals(refusal, InboxProcessing.restore(stored).refusal)
        stored.remove("refused")
        assertNull("a session stored by the old version", InboxProcessing.restore(stored).refusal)
        assertEquals(0, JSONArray(InboxProcessing.restore(stored).edits).length())
    }
}
