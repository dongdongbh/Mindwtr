package tech.dongdongbh.mindwtr.pilot

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class NotePasteTest {
    private fun image(id: String) = "![Image](mindwtr://attachment/$id)"

    @Test
    fun pastedImagesGoOnTheirOwnLinesAtTheCaretAndReplaceTheSelection() {
        assertEquals(TextFieldValue(image("a"), TextRange(image("a").length)), imageInsertion("", 0, 0, listOf("a")))
        val inserted = image("a") + "\n\n" + image("b")
        assertEquals(TextFieldValue("See \n$inserted\n now", TextRange(5 + inserted.length)), imageInsertion("See this now", 4, 8, listOf("a", "b")))
        assertEquals("a\n${image("a")}\nb", imageInsertion("a\nb", 2, 2, listOf("a"))?.text)
        assertNull(imageInsertion("ab", 1, 1, emptyList()))
        assertNull(imageInsertion("ab", 1, 3, listOf("a")))
    }

    @Test
    fun theImagePasteMarkerIsRemovedAndLeavesTheCaretWhereItWas() {
        assertEquals(TextFieldValue("ab", TextRange(1)) to 1, withoutPastedImages(TextFieldValue("a${PASTED_IMAGES}b", TextRange(1 + PASTED_IMAGES.length))))
        assertNull(withoutPastedImages(TextFieldValue("ab", TextRange(2))))
    }

    @Test
    fun onlyAnotherAppsContentImageCanBePasted() {
        val own = "tech.dongdongbh.mindwtr"
        assertTrue(pastableImage("content", "com.android.providers.media.documents", "image/png", own))
        assertFalse(pastableImage("file", null, "image/png", own))
        assertFalse(pastableImage("content", "$own.FileSystemFileProvider", "image/png", own))
        assertFalse(pastableImage("content", "com.example.files", "application/pdf", own))
        assertFalse(pastableImage("content", "com.example.files", null, own))
        assertFalse(pastableImage("content", null, "image/png", own))
    }

    @Test
    fun onlyTheNewLiveFileAttachmentCountsAsThePastedImage() {
        val before = """[{"id":"old","kind":"file"}]"""
        val after = """[{"id":"old","kind":"file"},{"id":"link","kind":"link"},{"id":"gone","kind":"file","deletedAt":"2026-12-14T00:00:00Z"},{"id":"new","kind":"file"}]"""
        assertEquals(listOf("new"), addedAttachmentIds(before, after))
        assertEquals(emptyList<String>(), addedAttachmentIds(before, before))
    }
}

