package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StoredDraftsTest {
    private fun task(title: String = "Call Bob", description: String = "Old note", assignedTo: String = "") =
        JSONObject().put("title", title).put("description", description).put("assignedTo", assignedTo)

    private fun flow(title: String = "Call Bob", description: String = "Old note", session: Boolean = true, vararg more: Pair<String, Any>) =
        InboxProcessing("s", JSONObject().put("taskId", "a").put("step", "decisions")
            .put("draft", task(title, description).put("delegateWho", "").put("nextAction", "").put("extraActions", JSONArray()).also { draft -> more.forEach { (name, value) -> draft.put(name, value) } })
            .apply { if (session) put("session", JSONObject().put("opened", task().put("id", "a"))) })

    private fun set(field: String, value: String) = JSONObject().put("edit", JSONObject().put("type", "set").put("field", field).put("value", value))

    @Test fun anInboxItemReopensOnlyWithTypedText() {
        assertFalse(flow().holdsText)
        assertTrue(flow(title = "Call Bob now").holdsText)
        assertTrue(flow(more = arrayOf("delegateWho" to "Sam")).holdsText)
        assertTrue(flow().copy(edits = listOf(set("title", "Call Bob now"))).holdsText)
        assertFalse(flow().copy(edits = listOf(JSONObject().put("mode", "quick"))).holdsText)
    }

    @Test fun inboxTextTypedOverAValueThatChangedAsksFirst() {
        val typed = flow(title = "Call Bob now")
        assertFalse("the same item", typed.overwritesNewer(task()))
        assertFalse("another field changed", typed.overwritesNewer(task(description = "Synced")))
        assertTrue("the title changed", typed.overwritesNewer(task(title = "Synced")))
        assertFalse("this text was saved", typed.overwritesNewer(task(title = "Call Bob now")))
        assertTrue("an edit still waits", flow().copy(edits = listOf(set("title", "Call Bob now"))).overwritesNewer(task(title = "Synced")))
        assertFalse("nothing typed", flow().overwritesNewer(task(title = "Synced")))
    }

    @Test fun savedInboxTextIsNotOfferedAgain() {
        val typed = flow(title = "Call Bob now", description = "New note")
        assertTrue(typed.alreadySaved(task("Call Bob now", "New note")))
        assertFalse(typed.alreadySaved(task("Call Bob now")))
        assertFalse(flow(title = "Call Bob now", more = arrayOf("delegateWho" to "Sam")).alreadySaved(task("Call Bob now")))
    }

    @Test fun anInboxItemStoredByAnOlderVersionIsComparedWithTheTask() {
        val stored = flow(title = "Call Bob now", session = false)
        assertTrue(stored.holdsText)
        assertFalse(stored.alreadySaved(task()))
        assertTrue(flow(session = false).alreadySaved(task()))
        assertEquals("Call Bob now", stored.typedText(task()))
    }

    @Test fun theQuestionShowsTheTypedInboxText() {
        val typed = flow(description = "New note", more = arrayOf("nextAction" to "Find his number", "extraActions" to JSONArray(listOf("", "Book a room")))).copy(edits = listOf(set("title", "Call Bob now")))
        assertEquals(listOf("Call Bob now", "New note", "Find his number", "Book a room"), typed.typedText(task()).lines())
    }

    @Test fun addTaskReopensOnlyWithTypedText() {
        val options = JSONObject().put("note", "")
        val empty = CaptureDraft("s", "", options, JSONObject().put("options", options))
        val note = JSONObject().put("edit", JSONObject().put("type", "setNote").put("value", "Note"))
        assertEquals(listOf(false, false, true, true), listOf(empty, empty.copy(text = " "), empty.copy(text = "Fence"), empty.copy(requests = listOf(note))).map { it.holdsText })

        val screen = { text: String, description: String -> CaptureModal("s", JSONObject(), JSONObject().put("text", text).put("description", description), JSONObject()) }
        assertEquals(listOf(false, true, true), listOf(screen("", " "), screen("Fence", ""), screen("", "Note")).map { it.holdsText })
    }
}
