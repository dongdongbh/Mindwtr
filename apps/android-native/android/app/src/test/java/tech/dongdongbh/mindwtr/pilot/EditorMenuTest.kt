package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.dongdongbh.mindwtr.pilot.EditorMenuAction.*


class EditorMenuTest {
    @Test fun aPlainTaskShowsRnsRowsInRnsOrder() {
        assertEquals(listOf(CopyLink, CopyId, Share, Duplicate, Promote, LayoutHelp, Cancel, Delete),
            editorMenuActions(readOnly = false, reference = false, hasProject = false, canSkip = false, canCancel = true))
    }

    @Test fun eachConditionalRowShowsOnlyWhenRnsConditionHolds() {
        assertEquals(listOf(CopyLink, CopyId, Share, Duplicate, Promote, ConvertToAction, ConvertToSection, LayoutHelp, Skip, Cancel, Delete),
            editorMenuActions(readOnly = false, reference = true, hasProject = true, canSkip = true, canCancel = true))
        assertEquals(listOf(CopyLink, CopyId, Share, Duplicate, Promote, LayoutHelp, Delete),
            editorMenuActions(readOnly = false, reference = false, hasProject = false, canSkip = false, canCancel = false))
    }

    @Test fun aReadOnlyTaskOffersOnlyTheCopyRows() {
        assertEquals(listOf(CopyLink, CopyId), editorMenuActions(readOnly = true, reference = true, hasProject = true, canSkip = true, canCancel = true))
    }

    @Test fun layoutHelpFollowsAddChecklistItemAndComesBeforeCancel() {
        assertEquals(listOf(CopyLink, CopyId, Share, Duplicate, Promote, Checklist, LayoutHelp, Cancel, Delete),
            editorMenuActions(readOnly = false, reference = false, hasProject = false, canSkip = false, canCancel = true, checklist = true))
        assertEquals(listOf(CopyLink, CopyId, Share, Duplicate, Promote, ConvertToAction, ConvertToSection, Checklist, LayoutHelp, Skip, Cancel, Delete),
            editorMenuActions(readOnly = false, reference = true, hasProject = true, canSkip = true, canCancel = true, checklist = true))
        assertEquals(listOf(CopyLink, CopyId),
            editorMenuActions(readOnly = true, reference = false, hasProject = false, canSkip = false, canCancel = true, checklist = true))
    }

    @Test fun onlyCancelAndDeleteAreDangerRows() {
        assertTrue(EditorMenuAction.entries.filter { it.danger } == listOf(Cancel, Delete))
    }
}
