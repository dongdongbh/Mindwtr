package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files


class DraftAttachmentsTest {
    private val a = """{"id":"a","kind":"file","title":"A.pdf","uri":"","localStatus":"missing","createdAt":"t","updatedAt":"t"}"""
    private val aDownloaded = """{"id":"a","kind":"file","title":"A.pdf","uri":"file:///f/attachments/a.pdf","localStatus":"available","createdAt":"t","updatedAt":"t"}"""
    private val b = """{"id":"b","kind":"link","title":"B","uri":"https://b.example","createdAt":"t","updatedAt":"t"}"""

    @Test fun anAnswerForAListTheDraftNoLongerHoldsIsSentAgain() {

        val sent = "[$a,$b]"
        val now = "[$aDownloaded,$b]"
        val removed = JSONObject().put("kind", "saved").put("attachments", org.json.JSONArray("[$a,${b.dropLast(1)},\"deletedAt\":\"t\"}]"))
        assertTrue(draftMoved(sent, now, removed))

        assertFalse(draftMoved(now, now, removed))
    }

    @Test fun aRefusalOrAnUnchangedDraftNeverResends() {
        assertFalse(draftMoved("[$a]", "[$aDownloaded]", JSONObject().put("kind", "refused").put("message", "no")))
        assertFalse(draftMoved("[$a]", "[$a]", JSONObject().put("kind", "saved")))
    }

    @Test fun aDiscardSettlesTheDraftOnlyWhenNoSaveIsOwed() {
        assertTrue(discardSettles(settle = true, saveOwed = false, attachmentsRead = true, readOnly = false))

        assertFalse(discardSettles(settle = true, saveOwed = true, attachmentsRead = true, readOnly = false))
        assertFalse(discardSettles(settle = false, saveOwed = false, attachmentsRead = true, readOnly = false))
        assertFalse(discardSettles(settle = true, saveOwed = false, attachmentsRead = false, readOnly = false))
        assertFalse(discardSettles(settle = true, saveOwed = false, attachmentsRead = true, readOnly = true))
    }

    @Test fun aSavesSettlementCommitsTheListTheSaveWroteNotTheDraft() {

        val half = JSONObject().put("base", org.json.JSONArray("[$a]")).put("value", org.json.JSONArray("[$aDownloaded,$b]"))
        val saved = JSONObject().put("taskRevision", "r2").put("attachmentsBase", org.json.JSONArray("[$a,$b]"))
        val input = savedSettlement("t1", half, saved)
        assertTrue(input.getJSONArray("committed").toString() == saved.getJSONArray("attachmentsBase").toString())
        assertTrue(input.getString("taskRevision") == "r2" && input.getString("taskId") == "t1")
        assertTrue(input.getJSONArray("draft").toString() == half.getJSONArray("value").toString())
    }

    @Test fun aRowSaysWhyItsFileIsNotUploaded() {
        val row = """{"id":"a","kind":"file","title":"A.pdf","missing":false,"canDownload":false,"downloading":false,"editText":null,"progress":null"""
        val rows = AttachmentRowView.list(JSONObject("""{"rows":[$row,"uploadNote":"attachments.serverRefused"},$row,"uploadNote":null}]}"""))
        assertEquals(listOf("attachments.serverRefused", null), rows.map { it.uploadNote })
    }

    @Test fun aTaskLinkFieldIsTouchedOnBlurAndAProjectsIsNot() {

        assertTrue(LinkSheet(AttachmentOwner("task", "t1")).blurred().touched)
        assertFalse(LinkSheet(AttachmentOwner("project", "p1")).blurred().touched)
    }

    @Test fun cameraCaptureFilesStayInsideCacheAndCleanUpStaleCaptures() {
        val cacheDir = Files.createTempDirectory("mindwtr-camera-test").toFile()
        try {
            val now = 1_765_000_000_000L
            val staleDir = File(cacheDir, CAMERA_CAPTURES_DIR).apply { mkdirs() }
            val staleFile = File(staleDir, "stale.jpg").apply {
                writeText("old")
                setLastModified(now - 25L * 60L * 60L * 1000L)
            }
            val recentFile = File(staleDir, "recent.jpg").apply {
                writeText("new")
                setLastModified(now - 1_000L)
            }
            val next = createCameraCaptureFile(cacheDir, now)
            assertEquals(staleDir, next.parentFile)
            assertTrue(next.name.startsWith("photo-") && next.name.endsWith(".jpg"))
            assertFalse(staleFile.exists())
            assertTrue(recentFile.exists())
        } finally {
            cacheDir.deleteRecursively()
        }
    }
}
