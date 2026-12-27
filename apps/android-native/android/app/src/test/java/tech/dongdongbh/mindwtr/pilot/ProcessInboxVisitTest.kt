package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProcessInboxVisitTest {
    private val view = JSONObject().put("taskId", "a").put("step", "file")
        .put("draft", JSONObject().put("title", "Typed title").put("description", "").put("projectId", "p1"))
        .put("session", JSONObject().put("opened", JSONObject().put("title", "Call Bob").put("description", "")))
    private val flow = InboxProcessing("s", view)

    private fun stored(flow: InboxProcessing) = InboxProcessing.restore(JSONObject(flow.state().toString()))

    @Test fun theItemWaitsOffTheScreenWhileTheProjectIsOpen() {
        assertTrue(flow.onScreen)
        val waiting = flow.copy(queued = "inboxCommit" to "fileIt").visitsProject()
        assertFalse(waiting.onScreen)
        assertFalse("an owed answer in the background is another state", waiting.hidden)
        assertNull("nothing is filed during the visit", waiting.queued)
        assertFalse(flow.copy(hidden = true).onScreen)
    }

    @Test fun theItemReturnsWithEveryChoice() {
        val long = mapOf("description" to RefusedText("Long", "too long"))
        val typed = flow.copy(openedAction = "Call Bob", refused = long)
        assertEquals(typed, typed.visitsProject().returned())
        assertTrue(typed.visitsProject().returned().onScreen)
    }

    @Test fun theStoredItemKeepsWaiting() {
        val waiting = stored(flow.visitsProject())
        assertTrue(waiting.visiting)
        assertEquals("Typed title", waiting.view.getJSONObject("draft").getString("title"))
        val older = flow.state().apply { remove("visiting") }
        assertTrue("stored by an older version", InboxProcessing.restore(JSONObject(older.toString())).onScreen)
    }

    @Test fun theItemOpensOnTheScreenAfterAFreshStart() {
        val waiting = stored(flow.copy(openedAction = "Call Bob").visitsProject())
        val resumed = InboxProcessing("s2", view)
        assertTrue(resumed.resumedFrom(waiting, freshStart = true).onScreen)
        assertFalse("Android ended the app behind the open project", resumed.resumedFrom(waiting, freshStart = false).onScreen)
        assertEquals("Call Bob", resumed.resumedFrom(waiting, freshStart = true).openedAction)
        assertTrue(resumed.resumedFrom(stored(flow), freshStart = false).onScreen)
    }

    @Test fun anInterruptedReturnAsksForTheLatestItemAgain() {
        val returned = flow.visitsProject().returned().copy(edits = listOf(JSONObject().put("refresh", true)))
        val waiting = stored(returned).resume().getJSONArray("waiting")
        assertEquals(JSONArray().put(JSONObject().put("refresh", true)).toString(), waiting.toString())
    }
}
