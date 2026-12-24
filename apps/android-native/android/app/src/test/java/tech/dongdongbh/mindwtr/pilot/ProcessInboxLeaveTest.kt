package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProcessInboxLeaveTest {
    private val opened = JSONObject().put("id", "a").put("title", "Call Bob").put("description", "Old note")

    private fun flow(title: String = "Call Bob", description: String = "Old note", opened: JSONObject = this.opened) = InboxProcessing("s", JSONObject()
        .put("taskId", "a").put("step", "decisions").put("draft", JSONObject().put("title", title).put("description", description).put("nextAction", "Not saved"))
        .put("session", JSONObject().put("opened", opened)))

    @Test fun onlyATypedTitleOrNoteIsSavedOnLeaving() {
        assertFalse(flow().typed)
        assertFalse(flow(title = " Call Bob ").typed)
        assertFalse("an empty title keeps the stored one", flow(title = "  ").typed)
        assertFalse("an item without a note", flow(description = "", opened = JSONObject().put("title", "Call Bob")).typed)
        assertTrue(flow(title = "Call Bob now").typed)
        assertTrue(flow(description = "New note").typed)
        assertTrue("a cleared note", flow(description = "").typed)
    }

    @Test fun leavingClosesWhenSavedAndStaysWhenRefused() {
        val next = JSONObject().put("taskId", "b").put("step", "decisions")
        assertNull(flow().answered(leaving = true, JSONObject().put("view", next).put("notice", JSONObject.NULL)))
        assertEquals("b", flow().answered(leaving = false, JSONObject().put("view", next).put("notice", JSONObject.NULL))?.taskId)
        assertNull("no item is left", flow().answered(leaving = false, JSONObject().put("view", JSONObject.NULL)))

        val typed = flow(title = "Call Bob /due:never")
        val refusal = JSONObject().put("view", typed.view).put("notice", JSONObject().put("message", "Invalid date command"))
        val stays = typed.answered(leaving = true, refusal)
        assertEquals("Call Bob /due:never", stays?.view?.getJSONObject("draft")?.getString("title"))
        assertEquals(true, stays?.leaveRefused)
        assertEquals("a refused Skip asks nothing", false, typed.answered(leaving = false, refusal)?.leaveRefused)
    }

    @Test fun aLeavingSkipStaysOneAfterARestart() {
        val action = FailedAction("inboxSkip", "r1", LEAVE_INBOX, patch = mapOf("sessionId" to "s"))
        assertEquals(true, InboxProcessing.restore(JSONObject(flow().copy(pending = action).state().toString())).pending?.leavesInbox)
        assertFalse(action.copy(title = "").leavesInbox)
    }
}
