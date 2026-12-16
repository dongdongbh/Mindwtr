package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class ProjectDetailsOrderTest {

    @Test fun colorIsTheLastDetailsField() {
        assertEquals(listOf("details", "details-calendar-reference", "details-status", "details-scope", "details-sections", "details-area",
            "details-notes", "details-attachments", "details-dates", "details-color"),
            projectDetailsKeys(open = true, notesOnTop = false, scope = true))
    }

    @Test fun notesWithTextShowAboveDetailsAndLeaveTheDetailsList() {
        assertEquals(listOf("notes-top", "details"), projectDetailsKeys(open = false, notesOnTop = true, scope = false))
        assertEquals(listOf("notes-top", "details", "details-calendar-reference", "details-status", "details-sections", "details-area",
            "details-attachments", "details-dates", "details-color"),
            projectDetailsKeys(open = true, notesOnTop = true, scope = false))
        assertEquals(listOf("details"), projectDetailsKeys(open = false, notesOnTop = false, scope = false))
    }

    @Test fun theNotesPreviewShowsThreeTextBlocksAndSkipsBlankLines() {
        val blocks = listOf("paragraph", "blank", "heading", "blank", "bulletList", "blank", "paragraph").map { JSONObject().put("type", it) }
        assertEquals(listOf("paragraph", "heading", "bulletList"), notesPeekBlocks(blocks).map { it.getString("type") })
    }

    @Test fun openNotesStayWhereTheyWereOpened() {
        assertTrue(projectNotesOnTop(stored = "Plan", expanded = false, openedOnTop = false))
        assertFalse(projectNotesOnTop(stored = " \n ", expanded = false, openedOnTop = true))
        assertFalse(projectNotesOnTop(stored = "", expanded = false, openedOnTop = false))
        assertTrue(projectNotesOnTop(stored = "", expanded = true, openedOnTop = true))
        assertFalse(projectNotesOnTop(stored = "Typed", expanded = true, openedOnTop = false))
    }
}
