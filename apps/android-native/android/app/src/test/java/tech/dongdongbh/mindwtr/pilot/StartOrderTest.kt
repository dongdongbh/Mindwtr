package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test


class StartOrderTest {
    private val events = mutableListOf<String>()

    private fun run(drain: StartOrder.Drain) = StartOrder.afterReplay({ events += "drain"; drain },
        owe = { events += "owe ${it.substringBefore(':')}" }, retryLater = { events += "retry" }, startSync = { events += "sync" },
        refreshWidgets = { events += "widgets" })

    @Test fun aFinishedDrainStartsSync() {
        assertEquals(true, run(StartOrder.Drain.Done))
        assertEquals(listOf("drain", "sync"), events)
    }

    @Test fun anOwedDrainHoldsSyncAndTheScreensBackAndRetries() {
        assertEquals(false, run(StartOrder.Drain.Failed("SAVE_FAILED: 1 queued item(s) stored but not yet saved, recorded or removed")))
        assertEquals(listOf("drain", "owe SAVE_FAILED", "retry"), events)
    }

    @Test fun aDrainThatLeftItemsQueuedStartsSyncAndKeepsTheScreens() {
        val left = "ACTION_FAILED: 1 queued item(s) left for a later drain"
        assertEquals(true, run(StartOrder.ingestFailed(left, StartOrder.Drain.Done)))
        assertEquals(listOf("drain", "sync"), events)
        assertEquals(StartOrder.Drain.Unswept, StartOrder.ingestFailed(left, StartOrder.Drain.Unswept))
    }

    @Test fun capturesSavedNextToAStuckOneAreOwedToTheUpload() {
        val owed = mutableListOf<Int>()
        assertEquals(StartOrder.Ingest(saved = 2, left = 1), StartOrder.ingested(JSONObject().put("ingested", 2).put("left", 1), owed::add))
        assertEquals(StartOrder.Ingest(saved = 0, left = 1), StartOrder.ingested(JSONObject().put("ingested", 0).put("left", 1), owed::add))
        assertEquals(StartOrder.Ingest(saved = 1, left = 0), StartOrder.ingested(JSONObject().put("ingested", 1).put("left", 0), owed::add))
        assertEquals(listOf(2, 0, 1), owed)
    }

    @Test fun anOwedOrUnreadyIngestStillHoldsTheRestBack() {
        val owed = "SAVE_FAILED: 1 queued item(s) stored but not yet saved, recorded or removed"
        assertEquals(StartOrder.Drain.Failed(owed), StartOrder.ingestFailed(owed, StartOrder.Drain.Done))
        assertEquals(StartOrder.Drain.Failed("Core ingest timed out"), StartOrder.ingestFailed("Core ingest timed out", StartOrder.Drain.Done))
    }

    @Test fun aStorageOrTimeoutFailureHoldsTheRestBackToo() {
        assertEquals(false, run(StartOrder.Drain.Failed("NOT_READY: the store is not loaded")))
        assertEquals(false, run(StartOrder.Drain.Failed("Core ingest timed out")))
        assertEquals(listOf("drain", "owe NOT_READY", "retry", "drain", "owe Core ingest timed out", "retry"), events)
    }

    @Test fun aDrainWaitingBehindAnotherOwedCommandRetriesWithoutReplacingIt() {
        assertEquals(false, run(StartOrder.Drain.Waiting))
        assertEquals(listOf("drain", "retry"), events)
    }

    @Test fun aDrainWhoseCheckOffSweepFailedStartsSyncKeepsTheScreensPublishesTheWidgetsAndRetries() {

        assertEquals(false, run(StartOrder.Drain.Unswept))
        assertEquals(listOf("drain", "sync", "widgets", "retry"), events)
    }

    @Test fun aMissingQueueFolderIsEmptyButAnUnreadableOneIsNot() {
        assertEquals(true, StartOrder.queueEmpty(null, exists = false))
        assertEquals(true, StartOrder.queueEmpty(emptyArray(), exists = true))
        assertEquals(false, StartOrder.queueEmpty(arrayOf("a.json"), exists = true))

        assertEquals(null, StartOrder.queueEmpty(null, exists = true))
    }
}
