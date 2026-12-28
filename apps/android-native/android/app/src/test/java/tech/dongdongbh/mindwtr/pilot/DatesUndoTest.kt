package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DatesUndoTest {
    private val sheetSave = FailedAction("taskDatesSave", "request-1", JSONObject().put("taskId", "a").toString())
    private val offer = JSONObject().put("title", "Call Sam").put("message", "Dates updated").put("undoLabel", "Undo")
    private fun reply(changed: Boolean, toast: JSONObject? = null) = JSONObject().put("id", "a").put("changed", changed).apply { toast?.let { put("toast", it) } }

    @Test fun aSaveFromTheDatesSheetShowsCoresMessageWithUndo() =
        assertEquals(DatesToast("Call Sam", "Dates updated", "Undo"), datesToast(sheetSave, reply(true, offer)))

    @Test fun nothingShowsForAnUnchangedSaveForUndoItselfOrWhileUndoMessagesAreOff() {
        assertNull(datesToast(sheetSave, reply(false)))
        assertNull(datesToast(sheetSave, reply(true)))
    }

    @Test fun aDeferKeepsItsOwnWordsAndLosesOnlyUndoWhileUndoMessagesAreOff() {
        val dates = JSONObject().put("startTime", "").put("dueDate", "")
        val option = JSONObject().put("draft", dates).put("toast", JSONObject().put("title", "Call Sam").put("message", "Defer until Jan 1, 2027"))
        val defer = deferSave("request-2", "a", JSONObject().put("base", dates), option)
        assertEquals(DatesToast("Call Sam", "Defer until Jan 1, 2027", "Undo"), datesToast(defer, reply(true, offer)))
        assertEquals(DatesToast("Call Sam", "Defer until Jan 1, 2027", null), datesToast(defer, reply(true)))
        assertEquals(setOf("taskId", "base", "draft", "defer"), JSONObject(defer.title).keys().asSequence().toSet())
    }

    @Test fun undoNamesTheTaskAndTheSaveOnly() {
        val undo = datesUndo(sheetSave)
        assertEquals("a", undo.getString("taskId"))
        assertEquals("request-1", undo.getString("undoOf"))
        assertEquals(2, undo.length())
    }

    @Test fun onlyAnUndoAsksForTheOpenTaskToBeReadAgain() {
        assertNull(undoneDatesTask(sheetSave))
        assertEquals("a", undoneDatesTask(FailedAction("taskDatesSave", "request-3", datesUndo(sheetSave).toString())))
        assertNull(undoneDatesTask(FailedAction("taskDestinationMove", "request-4", JSONObject().put("taskId", "a").put("undoOf", "b").toString())))
    }
}
