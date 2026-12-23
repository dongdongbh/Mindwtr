package tech.dongdongbh.mindwtr.pilot

import androidx.compose.ui.text.TextRange
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class FieldFocusTest {
    @Test fun leavingAFieldForgetsOnlyThatField() {
        val kept = FieldFocus("notes")
        kept.left("title")
        assertEquals("notes", kept.field)
        kept.left("notes")
        assertNull(kept.field)
    }

    @Test fun aSelectionStaysInsideShorterText() {
        assertEquals(TextRange(3, 5), FieldFocus("title", 3, 9).selection(5))
        assertEquals(TextRange.Zero, FieldFocus("title", 3, 9).selection(0))
    }
}
