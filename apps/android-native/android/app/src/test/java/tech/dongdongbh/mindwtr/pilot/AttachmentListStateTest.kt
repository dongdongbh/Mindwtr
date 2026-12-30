package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class AttachmentListStateTest {
    private val stored = """[{"id":"a"}]"""
    private val row = AttachmentRowView("a", "file", "Plan.pdf", missing = false, canDownload = false, downloading = false, editText = null,
        progress = false, percentage = null, uploadNote = null)

    private fun state(read: AttachmentRead?, list: String = stored) = attachmentListState("t1", list, read)

    @Test fun aTaskWithAttachmentsSaysLoadingUntilTheReadEnds() {
        assertEquals(AttachmentListState.Loading, state(null))
        assertEquals("a read of another task", AttachmentListState.Loading, state(AttachmentRead("t2", stored, listOf(row))))
        assertEquals("a read from before the list changed", AttachmentListState.Loading, state(AttachmentRead("t1", "[]", emptyList())))
        assertEquals(AttachmentListState.Rows, state(AttachmentRead("t1", stored, listOf(row))))
    }

    @Test fun aFailedReadSaysSoAndNeverNone() {
        assertEquals(AttachmentListState.Failed, state(AttachmentRead("t1", stored, emptyList(), "failed")))
        assertEquals(AttachmentListState.Failed, state(AttachmentRead("t1", stored, listOf(row), "failed")))
        assertEquals("a changed list is read again", AttachmentListState.Loading, state(AttachmentRead("t1", "[]", emptyList(), "failed")))
    }

    @Test fun noneShowsForATaskWithoutAttachmentsAndAfterAReadThatFoundNone() {
        assertEquals(AttachmentListState.Empty, state(null, list = "[]"))
        assertEquals("only removed attachments", AttachmentListState.Empty, state(AttachmentRead("t1", stored, emptyList())))
    }

    @Test fun shownRowsStayWhileAChangedListIsRead() {
        assertEquals(AttachmentListState.Rows, state(AttachmentRead("t1", "[]", listOf(row))))
    }
}
