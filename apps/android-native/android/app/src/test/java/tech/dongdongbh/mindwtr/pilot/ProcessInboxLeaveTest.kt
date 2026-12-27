package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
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

    private fun step(vararg fields: Pair<String, Any>) = JSONObject().put("taskId", "a").put("step", "file").put("draft",
        JSONObject().put("title", "Call Bob").put("description", "Old note").put("nextAction", "").put("delegateWho", "").put("extraActions", JSONArray())
            .also { draft -> fields.forEach { (name, value) -> draft.put(name, value) } })
    private fun opens(view: JSONObject, from: InboxProcessing = InboxProcessing("s", step())) =
        from.answered(leaving = false, JSONObject().put("view", view).put("notice", JSONObject.NULL))!!

    @Test fun leavingAsksBeforeAnExtraActionOrADelegateNameIsLost() {
        assertFalse(InboxProcessing("s", step()).losesText)
        assertFalse("an empty row holds no text", InboxProcessing("s", step("extraActions" to JSONArray(listOf("", " ")))).losesText)
        assertTrue(InboxProcessing("s", step("delegateWho" to "Sam")).losesText)
        assertTrue(InboxProcessing("s", step("extraActions" to JSONArray(listOf("", "Book a room")))).losesText)
    }

    @Test fun theNextActionThatTheAppFilledInIsNotTypedText() {
        val split = opens(step("convertToProject" to true, "nextAction" to "Call Bob"))
        assertFalse(split.losesText)
        val typed = split.copy(view = step("convertToProject" to true, "nextAction" to "Find the number"))
        assertTrue(typed.losesText)
        assertTrue("a refused Create project changes nothing", opens(typed.view, typed).losesText)
        assertTrue("after a restart", InboxProcessing.restore(JSONObject(typed.state().toString())).losesText)
        assertFalse(InboxProcessing.restore(JSONObject(split.state().toString())).losesText)
        assertFalse("a cancelled split has no next action", split.copy(view = step()).losesText)
        assertFalse("the next item", opens(step("convertToProject" to true, "nextAction" to "Pay rent").put("taskId", "b"), typed).losesText)
    }

    @Test fun discardStillSavesTheTitleAndNoteUnlessTheyWereRefused() {
        val long = RefusedText("Long", "too long")
        val other = InboxProcessing("s", step(), refused = mapOf("nextAction" to long))
        assertTrue(other.losesText)
        assertTrue(other.savesOnLeaving)
        assertFalse(other.copy(refused = mapOf("description" to long)).savesOnLeaving)
        assertFalse(other.copy(leaveRefused = true).savesOnLeaving)
    }

    private val leave = FailedAction("inboxSkip", "r1", LEAVE_INBOX, patch = mapOf("sessionId" to "s", "taskId" to "a", "step" to "file"))

    @Test fun leavingAsksAfterTheFirstFailedSave() {
        val flow = InboxProcessing("s", step("title" to "Call Bob today"), pending = leave)
        assertFalse("while nothing failed", flow.asksToLeave(null))
        assertTrue("after a failed leave", flow.asksToLeave(leave))
        val filing = leave.copy(kind = "inboxCommit", title = "reference")
        assertTrue("after a failed filing choice", flow.copy(pending = filing).asksToLeave(filing))
    }

    @Test fun anItemWhoseLeaveFailedOpensAgainWithItsTextAfterARestart() {
        val stored = InboxProcessing.restore(JSONObject(InboxProcessing("s", step("title" to "Call Bob today"), pending = leave).state().toString()))
        assertTrue(stored.failedToLeave && stored.reopens)
        assertEquals("Call Bob today", stored.view.getJSONObject("draft").getString("title"))
        assertFalse("a filing choice ends as before", stored.copy(pending = leave.copy(kind = "inboxCommit", title = "trash")).reopens)
        assertTrue(stored.copy(pending = null).reopens)
    }

    @Test fun leavingAsksBeforeATypedAssignedPersonIsLost() {
        fun assigned(before: String?, now: String) = InboxProcessing("s", step("assignedTo" to now)
            .put("session", JSONObject().put("opened", JSONObject().put("title", "Call Bob").put("assignedTo", before))))
        assertTrue("a typed name", assigned(null, "Sam").losesText)
        assertTrue("a changed name", assigned("Kim", "Sam").losesText)
        assertTrue("a removed name", assigned("Kim", "").losesText)
        assertFalse("the name was on the task", assigned("Kim", "Kim").losesText)
        assertFalse("typed and removed again", assigned(null, " ").losesText)
        val restarted = { flow: InboxProcessing -> InboxProcessing.restore(JSONObject(flow.state().toString())) }
        assertTrue("typed, after a restart", restarted(assigned("Kim", "Sam")).losesText)
        assertFalse("not typed, after a restart", restarted(assigned("Kim", "Kim")).losesText)
    }
}
