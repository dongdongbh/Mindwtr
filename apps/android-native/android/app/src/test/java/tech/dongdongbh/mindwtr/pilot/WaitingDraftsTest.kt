package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File


class WaitingDraftsTest {
    @get:Rule val folder = TemporaryFolder()

    private class Disk(var value: String? = null) : Workspace.RequestStore {
        override fun read() = value
        override fun write(value: String?): Boolean { this.value = value; return true }
    }

    private val open = mapOf<String, Any>("editorKey" to "key-1", "capturing" to true, "processing" to true)
    private fun start(disk: Disk, workspace: String = "personal") = WaitingDrafts(disk, workspace)

    @Test fun restartNamesOnlyTheDraftsThatAreOpen() {
        val saved = mapOf<String, Any?>("editorKey" to "key-1", "capturing" to true, "captureModal" to false, "processing" to true)
        val disk = Disk()
        start(disk).hold(WaitingDrafts.open(saved::get))

        assertEquals(open, start(disk).drafts)
    }

    @Test fun aStartThatEndsBeforeTheDraftsOpenKeepsThemForTheNextOne() {
        val disk = Disk().also { start(it).hold(open) }
        start(disk)
        assertEquals(open, start(disk).drafts)

        start(disk).startOpening()
        assertEquals(open to false, start(disk).let { it.drafts to it.brokeTheStart })
    }

    @Test fun draftsThatStopTheStartTwiceDoNotOpenAgain() {
        val disk = Disk().also { start(it).hold(open) }
        repeat(2) { start(disk).also { next -> assertFalse(next.brokeTheStart) }.startOpening() }

        assertTrue(start(disk).brokeTheStart)
    }

    @Test fun theRecordGoesAwayOnceItsDraftsAreOpen() {
        val disk = Disk().also { start(it).hold(open) }
        val next = start(disk)
        next.startOpening()
        next.hold(mapOf("processing" to true))
        assertEquals(mapOf("processing" to true), start(disk).drafts)

        next.hold(emptyMap())
        assertNull(disk.value)
        next.hold(open)
        next.startOpening()
        assertFalse(start(disk).brokeTheStart)
    }

    @Test fun draftsThatCrashTheScreenAfterTheyOpenAreSetAsideToo() {
        val disk = Disk().also { start(it).hold(open) }
        repeat(2) {
            start(disk).also { next -> assertFalse(next.brokeTheStart) }.apply {
                startOpening()
                opened(emptyMap())
                assertEquals(emptyMap<String, Any>(), drafts)
            }
        }
        assertEquals(open to true, start(disk).let { it.drafts to it.brokeTheStart })
    }

    @Test fun draftsThatStayedOpenAreForgottenAndTheOthersKeepWaiting() {
        val disk = Disk().also { start(it).hold(open) }
        start(disk).apply { startOpening(); opened(mapOf("processing" to true)); openedSafely() }
        assertEquals(mapOf("processing" to true), start(disk).drafts)

        start(disk).apply { startOpening(); opened(emptyMap()); openedSafely() }
        assertNull(disk.value)
    }

    @Test fun leavingBeforeTheDraftsOpenKeepsTheirRecord() {
        val disk = Disk().also { start(it).hold(open) }
        start(disk).apply { startOpening(); openedSafely() }
        assertEquals(open, start(disk).drafts)
    }

    @Test fun aRecordFromTheOtherWorkspaceOrADamagedOneIsIgnored() {
        val disk = Disk().also { start(it).hold(open) }
        assertEquals(emptyMap<String, Any>(), start(disk, "sandbox").drafts)
        for (damaged in listOf("", "{", "[]", """{"workspace":"personal","editorKey":7,"capturing":"yes"}"""))
            assertEquals(damaged, emptyMap<String, Any>(), start(Disk(damaged)).drafts)
    }

    @Test fun aDraftThatIsSetAsideKeepsItsText() {
        val file = folder.newFile("editor-key-1.json").apply { writeText("typed") }
        val unopened = File(folder.root, "unopened")
        WaitingDrafts.setAside(file, unopened)

        assertFalse(file.exists())
        assertEquals("typed", File(unopened, "editor-key-1.json").readText())
    }

    private fun view(description: String = "Typed", step: String = "decisions") = JSONObject().put("taskId", "a").put("step", step).put("mode", "quick").put("suggestionRevision", 2)
        .put("draft", JSONObject().put("title", "A").put("description", description))
        .put("session", JSONObject().put("opened", JSONObject().put("id", "a").put("description", "Old")).put("answers", JSONObject().put("twoMinute", "no")))

    @Test fun processInboxResumesFromTheValuesCoreSentWithTheItemOnScreen() {
        val waiting = JSONArray("""[{"edit":{"type":"set","field":"title","value":"Typed more"}},{"mode":"guided"},{"reload":true}]""")
        val flow = InboxProcessing("s", view()).copy(edits = List(waiting.length(), waiting::getJSONObject))
        val stored = InboxProcessing.restore(JSONObject(flow.state().toString()))

        assertTrue(stored.canResume)
        assertEquals("""{"answers":{"twoMinute":"no"},"draft":{"description":"Typed","title":"A"},"mode":"quick","opened":{"description":"Old","id":"a"},"suggestionRevision":2,"taskId":"a"}""",
            stored.resume().let { sent -> JSONObject(sent, sent.keys().asSequence().filter { it != "waiting" }.sorted().toList().toTypedArray()) }.sorted())
        assertEquals(waiting.toString(), stored.resume().getJSONArray("waiting").toString())
    }

    private fun JSONObject.sorted(): String = keys().asSequence().sorted().joinToString(",", "{", "}") { name ->
        JSONObject.quote(name) + ":" + when (val value = get(name)) { is JSONObject -> value.sorted(); is String -> JSONObject.quote(value); else -> value.toString() }
    }

    @Test fun anItemStoredByAnOlderVersionCannotResume() {
        val stored = InboxProcessing.restore(InboxProcessing("s", view().apply { remove("session") }).state())
        assertFalse(stored.canResume)
    }

    @Test fun aDamagedProcessInboxFileCountsAsNoStoredItem() {
        val store = ProcessingStore(folder.root)
        val unreadable = mutableListOf<Throwable>()
        assertNull(store.read(unreadable::add))
        store.write(InboxProcessing("s", view()).state())
        assertEquals("a", store.read(unreadable::add)?.taskId)
        assertEquals(emptyList<Throwable>(), unreadable)
        for (damaged in listOf("", "{", """{"sessionId":"s","view":{"taskId":"a","step":"x"}}""", """{"sessionId":"s","view":{"draft":{},"step":"x"}}""", """{"sessionId":"s"}""")) {
            store.file.writeText(damaged)
            assertNull(damaged, store.read(unreadable::add))
        }
        assertEquals(5, unreadable.size)
    }

    @Test fun onlyAnItemThatIsGoneOrUnreadableEndsTheResume() {
        for (final in listOf("STALE_REVISION: This item is no longer in the Inbox.", "INVALID_INPUT: resume must be a stored Process Inbox item"))
            assertEquals(final, true, cannotResumeInbox(final))
        for (temporary in listOf("SAVE_FAILED: Personal data has unsaved changes", "NOT_READY: starting", "ACTION_FAILED: Retry them first", "Core inboxStart timed out",
            "Core host stopped: saveDraft", null)) assertEquals(temporary, false, cannotResumeInbox(temporary))
    }

    @Test fun onlyADeletedTaskCountsAsGone() {
        assertTrue(taskIsGone(IllegalStateException("TASK_NOT_FOUND: Task not found")))
        for (kept in listOf("SAVE_FAILED: Personal data has unsaved changes", "NOT_READY: starting", "Core editorModel timed out", null))
            assertFalse("$kept", taskIsGone(IllegalStateException(kept)))
    }
}
