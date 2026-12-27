package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File


class ProofLineTest {
    private val sources = File("src/main/java/tech/dongdongbh/mindwtr/pilot")

    private fun calls(file: String, releaseCheck: String) = sources.resolve(file).readLines().filter { "releaseCheck=$releaseCheck" in it }.map { it.trim() }

    @Test fun everyProofLineReachesTheSharedLog() {
        val sites = listOf("EditorMenu.kt" to "v1.4.1/android-after-save-action", "InboxViewModel.kt" to "v1.4.1/android-after-save-action",
            "Pomodoro.kt" to "v1.4.1/pomodoro-stale-retry", "MenuModel.kt" to "v1.4.1/native-focus-sort", "NotePaste.kt" to "v1.4.1/android-note-paste-images")
        for ((file, releaseCheck) in sites) {
            val found = calls(file, releaseCheck)
            assertEquals("$file $releaseCheck", 1, found.size)
            assertEquals(found.single(), true, ".logLine(\"" in found.single())
        }
    }

    @Test fun theFieldsCarryTheReleaseCheckFromTheMessage() {
        val fields = proofFields("Native Android note images pasted releaseCheck=v1.4.1/android-note-paste-images", mapOf("count" to 1, "requested" to 2))
        assertEquals("v1.4.1/android-note-paste-images", fields.getString("releaseCheck"))
        assertEquals(1, fields.getInt("count"))
        assertEquals(2, fields.getInt("requested"))
        assertThrows(IllegalStateException::class.java) { proofFields("No check named", emptyMap()) }
    }
}
