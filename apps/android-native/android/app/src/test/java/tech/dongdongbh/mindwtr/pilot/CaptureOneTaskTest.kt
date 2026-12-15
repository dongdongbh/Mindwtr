package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureOneTaskTest {
    private val plan = JSONObject().put("text", "Trip @home").put("note", "typed\nBook flights\n  Pack")
    private val confirm = JSONObject().put("title", "Create 3 tasks?").put("message", "m")
        .put("confirmLabel", "Create tasks").put("oneTaskLabel", "Create as one task").put("cancelLabel", "Cancel")

    @Test fun thePopupSavesCoresTitleWithTheNoteSetFirst() {
        val view = JSONObject().put("options", JSONObject().put("note", "typed"))
        val asking = CaptureDraft.opened(view).copy(text = "Trip @home\nBook flights\n  Pack", confirm = confirm,
            lineIds = listOf("a", "b", "c"), linesText = "imported")

        val oneTask = asking.asOneTask(plan)

        assertEquals("Trip @home", oneTask.text)
        assertNull(oneTask.confirm)
        assertTrue(oneTask.lineIds.isEmpty())
        assertNull(oneTask.linesText)
        assertEquals("save", oneTask.queuedSave)
        val edit = oneTask.requests.single().getJSONObject("edit")
        assertEquals("setNote", edit.getString("type"))
        assertEquals("typed\nBook flights\n  Pack", edit.getString("value"))
        assertEquals(asking.captureId, oneTask.captureId)
    }

    @Test fun theCaptureScreenSavesCoresTitleAndDescription() {
        val draft = JSONObject().put("text", "Trip @home\nBook flights").put("description", "typed").put("failed", false)
        val asking = CaptureModal("s", JSONObject(), draft, JSONObject(), confirm = confirm, lineIds = listOf("a", "b"))

        val oneTask = asking.asOneTask(plan)

        assertEquals("Trip @home", oneTask.draft.getString("text"))
        assertEquals("typed\nBook flights\n  Pack", oneTask.draft.getString("description"))
        assertNull(oneTask.confirm)
        assertTrue(oneTask.lineIds.isEmpty())
        assertEquals(false, oneTask.queuedSave)
        assertEquals(listOf("setText" to "Trip @home", "setDescription" to "typed\nBook flights\n  Pack"),
            oneTask.edits.map { it.getString("type") to it.getString("value") })
        assertEquals(asking.captureId, oneTask.captureId)
    }
}
