package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureNoteTest {
    private val options = JSONObject().put("note", "Ask")
    private val draft = CaptureDraft("session", "Fence", options, JSONObject().put("options", options))

    private fun edit(type: String, value: Any) = JSONObject().put("edit", JSONObject().put("type", type).put("value", value))
    private fun CaptureDraft.typed(note: String) = copy(requests = requests + edit("setNote", note))
    private fun CaptureDraft.answered(note: String) = copy(options = JSONObject().put("note", note), requests = requests.drop(1))

    @Test fun aLateAnswerNeverReplacesANewerTypedNote() {
        val typed = draft.typed("Ask N").typed("Ask No")
        assertEquals("Ask No", typed.note())
        val first = typed.answered("Ask N")
        assertEquals("Ask No", first.note())
        assertEquals("Ask Nor", first.typed("Ask Nor").note())
        assertEquals("Ask No", first.answered("Ask No").note())
    }

    @Test fun aClearedNoteStaysEmptyWhileCoreStillHoldsTheOldOne() {
        assertEquals("", draft.typed("").note())
    }

    @Test fun otherQueuedEditsLeaveTheNoteAlone() {
        assertEquals("Ask N", draft.typed("Ask N").copy(requests = draft.typed("Ask N").requests + edit("setPriority", "high")).reading().note())
        assertEquals("Ask", draft.reading().note())
    }

    @Test fun aNoteThatTheUserDidNotTypeFillsTheField() {
        val oneTask = draft.asOneTask(JSONObject().put("text", "Trip").put("note", "Book flights\nPack"))
        assertEquals("Book flights\nPack", oneTask.note())
        assertEquals("", draft.copy(options = JSONObject().put("note", "")).note())
    }

    @Test fun aRestoredDraftShowsTheNoteThatCoreHadNotAnswered() {
        val saved = JSONObject(draft.typed("Ask Nora").reading().state().toString())
        assertEquals(1, (saved.get("edits") as JSONArray).length())
        assertEquals("Ask Nora", CaptureDraft.restore(saved).note())
    }

    @Test fun aFailedRequestKeepsTheTypedNote() {
        val queued = draft.copy(requests = listOf(edit("selectProject", "gone"))).typed("Ask Nor").typed("Ask Nora").copy(queuedSave = "save")
        val kept = queued.refused()
        assertEquals("Ask Nora", kept.note())
        assertEquals("Ask Nora", kept.options.getString("note"))
        assertEquals(0, kept.requests.size)
        assertEquals(null, kept.queuedSave)
        assertEquals("Ask Nora", draft.typed("Ask Nora").refused().note())
    }

    @Test fun aNoteOverTheLimitGoesBackToTheLastAcceptedOne() {
        assertEquals("Ask", draft.typed("a".repeat(500_001)).refused().note())
        assertEquals(500_000, draft.typed("a".repeat(500_000)).refused().note().length)
    }
}
