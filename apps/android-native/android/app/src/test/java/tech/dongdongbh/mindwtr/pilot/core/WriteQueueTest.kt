package tech.dongdongbh.mindwtr.pilot.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder


class WriteQueueTest {
    @get:Rule val folder = TemporaryFolder()

    private data class Call(val method: String, val write: Boolean)

    @Test fun aWriteWaitsForTheWriteBeforeItWhileReadsStartAtOnce() {
        val queue = WriteQueue<Call> { it.write }

        val addFile = Call("attachmentAddFile", write = true)
        val links = Call("attachmentLinks", write = true)
        val read = Call("window", write = false)
        assertTrue(queue.admit(addFile))
        assertFalse("attachmentLinks waits for attachmentAddFile", queue.admit(links))
        assertTrue("a read starts while a write waits", queue.admit(read))
        assertNull("a read ending starts nothing", queue.ended(read))
        assertSame("attachmentAddFile answered: attachmentLinks starts", links, queue.ended(addFile))
        assertNull(queue.ended(links))
        assertTrue(queue.admit(Call("complete", write = true)))
    }

    @Test fun writesStartInTheOrderTheyCame() {
        val queue = WriteQueue<Call> { it.write }
        val writes = (1..4).map { Call("w$it", write = true) }
        assertTrue(queue.admit(writes[0]))
        writes.drop(1).forEach { assertFalse(queue.admit(it)) }
        val started = mutableListOf(writes[0])
        var next: Call? = queue.ended(writes[0])
        while (next != null) {
            started += next
            next = queue.ended(next)
        }
        assertEquals(writes, started)
    }

    @Test fun onlyTheRunningWriteEndingStartsTheNextAndCloseHandsBackTheWaiting() {
        val queue = WriteQueue<Call> { it.write }
        val first = Call("a", write = true)
        val second = Call("b", write = true)
        val nested = Call("nested", write = true)
        assertTrue(queue.admit(first))
        assertFalse(queue.admit(second))
        assertNull("a write never admitted (a nested call) ends without starting another", queue.ended(nested))
        assertEquals(listOf(second), queue.close())
        assertNull(queue.ended(first))
        assertTrue(queue.admit(Call("c", write = true)))
    }

    @Test fun aWriteWhoseStartThrowsFailsAndTheNextWriteStillStarts() {
        val queue = WriteQueue<Call> { it.write }
        val broken = Call("saveDraft", write = true)
        val waiting = Call("complete", write = true)
        val failure = IllegalStateException("send failed")
        assertTrue(queue.admit(broken))
        assertFalse(queue.admit(waiting))
        val failed = mutableListOf<Pair<Call, Throwable>>()
        val launched = mutableListOf<Call>()
        runCatching { queue.runAdmitted(broken, { throw failure }, { call, error -> failed += call to error }, { launched += it }) }
        assertEquals("the broken write is answered with its failure", listOf(broken to failure), failed)
        assertEquals("the waiting write starts", listOf(waiting), launched)
        assertNull("the broken write no longer holds the queue", queue.ended(broken))

        queue.runAdmitted(waiting, {}, { _, _ -> throw AssertionError("a clean start does not fail") }, { throw AssertionError("a clean start launches nothing") })
        assertFalse("a clean start keeps the queue until the write ends", queue.admit(Call("archive", write = true)))
    }

    @Test fun aWriteThatFailsBeforeTheCoreAcceptsItNeverReplaysOverTheNewerWrite() {
        val dir = folder.newFolder("journal")
        val journal = WriteJournal(dir, syncDirectory = {})
        val work = checkNotNull(journal.append("setAreaFilter", listOf("""{"included":["work"],"excluded":[]}""")))
        val home = checkNotNull(journal.append("setAreaFilter", listOf("""{"included":["home"],"excluded":[]}""")))

        assertFalse("an accepted write keeps its entry until it ends", dropUnacceptedWrite(journal, work, accepted = true))
        assertTrue("the Work filter never reached the core: its entry is dropped", dropUnacceptedWrite(journal, work, accepted = false))
        assertTrue(journal.settle(home, null))
        assertEquals("nothing replays on the next start", emptyList<String>(), WriteJournal(dir, syncDirectory = {}).pending().map { it.text })
        assertFalse("a read has no entry to drop", dropUnacceptedWrite(journal, null, accepted = false))
    }

    @Test fun aPollThatThrowsAfterTheCoreAcceptedTheWriteKeepsItRunning() {
        val queue = WriteQueue<Call> { it.write }
        val accepted = Call("setAreaFilter", write = true)
        val waiting = Call("complete", write = true)
        assertTrue(queue.admit(accepted))
        assertFalse(queue.admit(waiting))
        val failed = mutableListOf<Call>()
        val launched = mutableListOf<Call>()
        val pollFailures = mutableListOf<Exception>()
        var answer: String? = "unset"
        queue.runAdmitted(accepted, {
            answer = answerOrPending<String>({ throw IllegalStateException("poll failed") }, { pollFailures += it })
        }, { call, _ -> failed += call }, { launched += it })

        assertNull("a failed poll reads as no answer yet", answer)
        assertEquals(1, pollFailures.size)
        assertEquals("the accepted write is not failed", emptyList<Call>(), failed)
        assertEquals("the next write waits for the accepted write to end", emptyList<Call>(), launched)
        assertFalse(queue.admit(Call("archive", write = true)))
        assertSame(waiting, queue.ended(accepted))
    }

    private fun expireWith(case: String, cancel: (Call) -> String?, resume: (Call, String) -> Unit) {
        val queue = WriteQueue<Call> { it.write }
        val expired = Call("saveDraft", write = true)
        val waiting = Call("complete", write = true)
        assertTrue(queue.admit(expired))
        assertFalse(queue.admit(waiting))
        val stops = mutableListOf<Call>()
        val launched = mutableListOf<Call>()
        var failedAtStop = emptyList<Call>()
        val escaped = runCatching {
            queue.expire(expired, cancel, resume, { call, _ -> stops += call; failedAtStop = queue.close() }, { launched += it })
        }.exceptionOrNull()

        assertNull("$case: the failure does not escape the expiry", escaped)
        assertEquals("$case: the host stops once for the expired write", listOf(expired), stops)
        assertEquals("$case: the waiting write fails at once instead of hanging", listOf(waiting), failedAtStop)
        assertEquals("$case: no write launches on a stopped host", emptyList<Call>(), launched)
    }

    @Test fun aTimedOutWriteWhoseCancelDrainOrResumeFailsStopsTheHostAndFailsTheWaitingWrite() {
        val failure = IllegalStateException("engine failed")
        expireWith("cancel or drain throws", { throw failure }, { _, _ -> })
        expireWith("drain never ends", { null }, { _, _ -> })
        expireWith("resume throws", { OK }, { _, _ -> throw failure })
    }

    @Test fun aTimedOutWriteThatDrainsStartsTheWaitingWrite() {
        val queue = WriteQueue<Call> { it.write }
        val expired = Call("saveDraft", write = true)
        val waiting = Call("complete", write = true)
        assertTrue(queue.admit(expired))
        assertFalse(queue.admit(waiting))
        val resumed = mutableListOf<Call>()
        val launched = mutableListOf<Call>()
        queue.expire(expired, { OK }, { call, _ -> resumed += call }, { _, _ -> throw AssertionError("a drained write does not stop the host") }, { launched += it })

        assertEquals(listOf(expired), resumed)
        assertEquals(listOf(waiting), launched)
    }

    private fun areaFilter(area: String) = """{"included":["$area"],"excluded":[]}"""

    private fun WriteJournal.settleWith(entry: WriteJournal.Entry, reply: String) =
        settle(entry, JSONObject(reply).let { if (it.getBoolean("ok")) null else it.getString("error") })

    @Test fun aTimedOutWriteThatDrainsSettlesItsEntryFromTheDrainedReplyBeforeTheNextWriteStarts() {
        val dir = folder.newFolder("journal")
        val journal = WriteJournal(dir, syncDirectory = {})
        val work = checkNotNull(journal.append("setAreaFilter", listOf(areaFilter("work"))))
        val home = checkNotNull(journal.append("setAreaFilter", listOf(areaFilter("home"))))
        val queue = WriteQueue<Call> { it.write }
        val expired = Call("setAreaFilter work", write = true)
        val newer = Call("setAreaFilter home", write = true)
        assertTrue(queue.admit(expired))
        assertFalse(queue.admit(newer))
        val steps = mutableListOf<String>()

        queue.expire(expired, { OK }, { _, drained -> steps += "settle work from $drained"; journal.settleWith(work, drained) },
            { _, _ -> throw AssertionError("a drained write does not stop the host") },
            { steps += "start home"; journal.settle(home, null) })

        assertEquals("the drained reply settles the timed-out write before the newer write starts", listOf("settle work from $OK", "start home"), steps)
        assertEquals("the Work filter never replays over Home on the next start", emptyList<String>(), WriteJournal(dir, syncDirectory = {}).pending().map { it.text })
    }

    @Test fun aNestedWriteThatFailsSettlesFromItsDrainedReplyDropsItsEntryOrKeepsItOnlyWhenTheHostStopped() {
        val dir = folder.newFolder("journal")
        val journal = WriteJournal(dir, syncDirectory = {})
        fun left(area: String, failure: Throwable, hostStopped: Boolean): Boolean {
            val entry = checkNotNull(journal.append("setAreaFilter", listOf(areaFilter(area))))
            endFailedWrite(failure, hostStopped, { journal.settleWith(entry, it) }, { dropUnacceptedWrite(journal, entry, accepted = false) })
            return WriteJournal(dir, syncDirectory = {}).pending().any { it.text == entry.text }
        }

        assertFalse("a timeout whose call drained and committed leaves nothing to replay", left("a", TimedOut("setAreaFilter", OK), hostStopped = false))
        assertFalse("a timeout whose call drained with a refusal leaves nothing to replay", left("b", TimedOut("setAreaFilter", """{"ok":false,"error":"INVALID_INPUT: no"}"""), hostStopped = false))
        assertTrue("a timeout whose call drained with a failed save keeps its owed retry", left("c", TimedOut("setAreaFilter", """{"ok":false,"error":"SAVE_FAILED: disk"}"""), hostStopped = false))
        assertFalse("a failure on a running host is the caller's to retry: the entry is dropped", left("d", IllegalStateException("poll failed"), hostStopped = false))
        assertTrue("a stopped host keeps the entry for the next start's replay, ahead of any newer write", left("e", IllegalStateException("Core host stopped"), hostStopped = true))
    }

    @Test fun aTimedOutJournaledWriteWhoseDrainedReplySucceededAnswersWithItsValueAndAnyOtherDrainStaysATimeout() {
        val saved = """{"ok":true,"value":{"outcome":"saved"}}"""
        assertEquals("the drained success is the journaled write's answer", "saved",
            drainedReply("captureSubmit", saved, journaled = true).getJSONObject("value").getString("outcome"))
        for (refused in listOf("""{"ok":false,"error":"INVALID_INPUT: no"}""", """{"ok":false,"error":"SAVE_FAILED: disk"}""",
            """{"ok":false,"error":"The host operation timed out"}""")) {
            val failure = runCatching { drainedReply("captureSubmit", refused, journaled = true) }.exceptionOrNull()
            assertTrue("$refused stays a timeout", failure is TimedOut)
            assertEquals(refused, (failure as TimedOut).drained)
        }
        val read = runCatching { drainedReply("netDeadline", saved, journaled = false) }.exceptionOrNull()
        assertTrue("a call that is not a journaled write stays a timeout even when it ignored the cancel", read is TimedOut)
    }

    @Test fun aHostStopIsKeptOnDiskUntilTheNextStartTakesItOnce() {
        val file = java.io.File(folder.newFolder("logs"), "host-stop.json")
        val record = HostStopRecord(file)
        assertNull("no stop before one happened", record.take())
        record.save("captureSubmit", "drain-timeout")
        val stop = checkNotNull(HostStopRecord(file).take()) { "the next process reads the stop" }
        assertEquals("captureSubmit", stop.getString("method"))
        assertEquals("drain-timeout", stop.getString("cause"))
        assertNull("a stop is reported once", HostStopRecord(file).take())
        file.writeText("{not json")
        assertNull("an unreadable record reports nothing", record.take())
        assertFalse("and is removed", file.exists())
    }

    private companion object {
        const val OK = """{"ok":true,"value":null}"""
    }
}
