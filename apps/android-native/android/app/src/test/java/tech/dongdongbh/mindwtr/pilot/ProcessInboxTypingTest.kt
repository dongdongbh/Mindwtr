package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ProcessInboxTypingTest {
    private fun set(field: String, value: String) = JSONObject().put("edit", JSONObject().put("type", "set").put("field", field).put("value", value))
    private fun extra(index: Int, value: String) = JSONObject().put("edit", JSONObject().put("type", "setExtraAction").put("index", index).put("value", value))
    private fun List<JSONObject>.shown() = map { input -> input.optJSONObject("edit")?.let { "${it.opt("field") ?: it.opt("index")}=${it.getString("value")}" } ?: "$input" }

    @Test fun fastTypingWithASlowAnswerSendsTheFirstLetterAndTheLastText() {
        val typed = "Call Bob tomorrow".indices.map { "Call Bob tomorrow".take(it + 1) }
        var waiting = emptyList<JSONObject>()
        var inFlight: JSONObject? = null
        val sent = mutableListOf<String>()
        for ((at, text) in typed.withIndex()) {
            waiting = waiting.withEdit(set("title", text), inFlight)
            if (inFlight == null) inFlight = waiting.first()
            if (at == 9) { sent += waiting.first().getJSONObject("edit").getString("value"); waiting = waiting.drop(1); inFlight = waiting.first() }
        }
        assertEquals(2, waiting.size)
        sent += waiting.map { it.getJSONObject("edit").getString("value") }
        assertEquals(listOf("C", "Call Bob t", "Call Bob tomorrow"), sent)
    }

    @Test fun theEditInFlightIsNeverReplaced() {
        val inFlight = set("title", "A")
        assertEquals(listOf("title=A", "title=AB"), listOf(inFlight).withEdit(set("title", "AB"), inFlight).shown())
    }

    @Test fun editsOfOtherFieldsKeepTheirOrder() {
        val edits = listOf(set("title", "A"), set("description", "N"), set("title", "AB"), set("title", "ABC"), extra(0, "x"), extra(1, "y"), extra(1, "yz"))
        assertEquals(listOf("title=A", "description=N", "title=ABC", "0=x", "1=yz"),
            edits.fold(emptyList<JSONObject>()) { waiting, edit -> waiting.withEdit(edit, null) }.shown())
    }

    @Test fun otherChangesAreNeverReplaced() {
        val toggle = JSONObject().put("edit", JSONObject().put("type", "toggleTag").put("value", "#a"))
        val mode = JSONObject().put("mode", "quick")
        val edits = listOf(toggle, JSONObject(toggle.toString()), mode, JSONObject(mode.toString()))
        assertEquals(4, edits.fold(emptyList<JSONObject>()) { waiting, edit -> waiting.withEdit(edit, null) }.size)
    }

    @Test fun theStoredItemKeepsTheLastText() {
        val inFlight = set("title", "A")
        val waiting = listOf("AB", "ABC").fold(listOf(inFlight)) { edits, text -> edits.withEdit(set("title", text), inFlight) }
        val view = JSONObject().put("taskId", "a").put("step", "decisions").put("draft", JSONObject().put("title", "")).put("session", JSONObject())
        assertEquals("[title=A, title=ABC]", InboxProcessing.restore(JSONObject(InboxProcessing("s", view, edits = waiting).state().toString())).edits.shown().toString())
    }
}
