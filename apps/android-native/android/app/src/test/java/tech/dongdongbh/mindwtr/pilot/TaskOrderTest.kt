package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.dongdongbh.mindwtr.pilot.core.WriteJournal


class TaskOrderTest {
    private val ordered = JSONObject().put("savedFilterId", "desk").put("taskOrder", JSONObject().put("label", "Reorder"))
    private val sorted = JSONObject().put("savedFilterId", "desk")

    @Test fun choosingMyOrderOrLeavingItWritesTheFilterOrder() {
        assertTrue(choosesTaskOrder(sorted, "manual"))
        assertTrue(choosesTaskOrder(ordered, "title"))
        assertTrue(choosesTaskOrder(ordered, "manual"))
    }

    @Test fun aSortWithoutMyOrderStaysATemporarySort() {
        assertFalse(choosesTaskOrder(sorted, "title"))
        assertFalse(choosesTaskOrder(null, "title"))
    }

    @Test fun aMoveNamesTheRowAboveOrTheTopAndTheOrderItSaw() {
        val below = taskOrderMove("a", JSONObject().put("type", "task").put("id", "b"), "2026-12-27T00:00:00.000Z")
        assertEquals(setOf("type", "taskId", "after", "expected"), below.keys().asSequence().toSet())
        assertEquals(listOf("move", "a", "b", "2026-12-27T00:00:00.000Z"), listOf("type", "taskId", "after", "expected").map(below::getString))
        val top = taskOrderMove("a", null, "2026-12-27T00:00:00.000Z")
        assertTrue(top.has("after"))
        assertTrue(top.isNull("after"))
    }

    @Test fun theOrderCommandIsAJournaledWrite() {
        assertEquals("{requestId}", WriteJournal.MENU["savedFilterTaskOrder"])
        assertFalse("savedFilterTaskOrder" in WriteJournal.UNJOURNALED)
    }

    @Test fun theDragHandleIsAtTheEndOfTheRowInBothReadingDirections() {
        val touched = { x: Float, rtl: Boolean -> onDragHandle(x, width = 1080, inset = 32f, handle = 116f, rtl = rtl) }
        assertTrue(touched(990f, false))
        assertFalse(touched(90f, false))
        assertTrue(touched(90f, true))
        assertFalse(touched(990f, true))
        assertFalse(touched(1070f, false))
        assertFalse(touched(10f, true))
    }
}
