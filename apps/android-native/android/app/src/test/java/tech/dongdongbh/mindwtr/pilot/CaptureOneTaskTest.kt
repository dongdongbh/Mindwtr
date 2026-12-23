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

    private class Shell(var draft: CaptureDraft) {
        var busy = false
        val saves = mutableListOf<String>()
        val posts = ArrayDeque<() -> Unit>()

        fun ui(block: () -> Unit) { posts.addLast(block) }

        fun perform(finished: () -> Unit, work: (Shell) -> Unit) {
            busy = true
            work(this)
            ui { busy = false; finished() }
        }

        fun pump() {
            if (busy) return
            val next = draft.requests.firstOrNull()
            if (next != null) {
                draft = draft.copy(requests = draft.requests.drop(1))
                return pump()
            }
            if (draft.queuedSave == null) return
            draft = draft.copy(queuedSave = null)
            saves += draft.text
        }

        fun drain() { repeat(20) { posts.removeFirstOrNull()?.invoke() ?: return } }
    }

    private val open = CaptureDraft.opened(JSONObject().put("options", JSONObject()))

    @Test fun oneTaskIsSavedOnceWhenTheReadAnswersBeforeBusyClears() {
        val shell = Shell(open.copy(text = "Trip @home\nBook flights", confirm = confirm, lineIds = listOf("a", "b")))

        readThenPump(shell::perform, shell::ui, shell::pump, { _: Shell -> plan }) { shell.draft = shell.draft.asOneTask(it) }
        shell.drain()

        assertEquals(listOf("Trip @home"), shell.saves)
        assertTrue(shell.draft.requests.isEmpty())
    }

    @Test fun anImportedLineIsReadWhenItsFileAnswersBeforeBusyClears() {
        val shell = Shell(open)

        readThenPump(shell::perform, shell::ui, shell::pump, { _: Shell -> "Imported line" }) { shell.draft = shell.draft.copy(text = it).reading() }
        shell.drain()

        assertEquals("Imported line", shell.draft.text)
        assertTrue(shell.draft.requests.isEmpty())
    }
}
