package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class PaneSettleTest {
    private var draft: OpenDraft? = OpenDraft("first", "task", unsaved = true, blocked = false)
    private var busy = false
    private var saves = 0
    private val idle = ArrayDeque<() -> Unit>()
    private val events = mutableListOf<String>()
    private val kept = mutableListOf<UserStep?>()
    private val settle: PaneSettle = PaneSettle({ draft }, { busy }, { saves += 1 }, { draft = null; events += "closed" }, { idle += it }, { it() },
        { task, step, ran -> events += "$task $step"; ran() }, { kept += settle.chosen("first") },
        { goal, outcome -> events += "$goal $outcome" })

    private fun drain() { while (idle.isNotEmpty()) idle.removeFirst()() }

    private fun finishSave() {
        val kept = settle.keeps("first")
        val steps = settle.saved("first")
        draft = draft?.copy(unsaved = false)?.takeIf { kept }
        steps?.run()
        drain()
    }

    private fun open(task: String, goal: SettleGoal = SettleGoal.Keep) = settle.request(goal, { events += "stay $task" }) { events += "open $task" }

    @Test fun withNoOpenTaskTheActionRunsAtOnce() {
        draft = null
        open("second")
        assertEquals(listOf("open second"), events)
    }

    @Test fun aCleanTaskIsNotSavedAgain() {
        draft = draft?.copy(unsaved = false)
        open("second")
        open("inbox", SettleGoal.Close)
        assertEquals(listOf("open second", "closed", "open inbox"), events)
        assertEquals(0, saves)
    }

    @Test fun anUnsavedDraftIsSavedBeforeTheNextTaskOpens() {
        open("second")
        assertEquals(1, saves)
        assertTrue(events.isEmpty())
        assertTrue(settle.keeps("first"))
        finishSave()
        assertEquals(listOf("Keep saved", "open second"), events)
        assertFalse(settle.keeps("first"))
    }

    @Test fun leavingTheScreenDoesNotKeepTheTaskAfterItsSave() {
        open("inbox", SettleGoal.Close)
        assertFalse(settle.keeps("first"))
        finishSave()
        assertEquals(listOf("Close saved", "open inbox"), events)
    }

    @Test fun aRefusedSaveKeepsTheTaskAndDropsTheNextStepForGood() {
        open("second")
        settle.refused("first")
        assertEquals(listOf("Keep refused", "stay second"), events)
        assertTrue(settle.wasRefused("first"))
        assertNull(settle.saved("first"))
        drain()
        assertEquals(listOf("Keep refused", "stay second"), events)
        assertFalse(settle.wasRefused("first"))
    }

    @Test fun aPlainSaveFollowsTheWindowAndAWaitingStepDecidesOtherwise() {
        assertTrue(settle.keeps("first", unasked = true))
        assertFalse(settle.keeps("first", unasked = false))
        open("inbox", SettleGoal.Close)
        assertFalse(settle.keeps("first", unasked = true))
        open("second")
        assertTrue(settle.keeps("first", unasked = false))
    }

    @Test fun aRefusalWithNothingWaitingIsNotRemembered() {
        settle.refused("first")
        assertFalse(settle.wasRefused("first"))
    }

    @Test fun anOwedActionOrACompletionInProgressBlocksTheSwitch() {
        draft = draft?.copy(blocked = true)
        open("second")
        assertEquals(listOf("stay second"), events)
        assertEquals(0, saves)
    }

    @Test fun aTapWhileTheAppIsBusyWaitsAndThenSaves() {
        busy = true
        open("second")
        assertEquals(0, saves)
        busy = false
        drain()
        assertEquals(1, saves)
        finishSave()
        assertEquals(listOf("Keep saved", "open second"), events)
    }

    @Test fun aSecondTapDuringTheSaveWinsWithoutASecondSave() {
        open("second")
        busy = true
        open("third")
        finishSave()
        assertEquals(1, saves)
        assertEquals(listOf("stay second", "Keep saved", "open third"), events)
    }

    @Test fun aListActionRunsBeforeTheRowThatWasTappedDuringItsSave() {
        open("star", SettleGoal.Act)
        open("second")
        assertTrue(settle.keeps("first"))
        finishSave()
        assertEquals(1, saves)
        assertEquals(listOf("Act saved", "open star", "open second"), events)
    }

    @Test fun theRowWaitsUntilTheListActionHasEnded() {
        open("star", SettleGoal.Act)
        open("second")
        val steps = settle.saved("first")
        draft = draft?.copy(unsaved = false)
        steps?.run()
        idle.removeFirst()()
        assertEquals(listOf("Act saved", "open star"), events)
        drain()
        assertEquals(listOf("Act saved", "open star", "open second"), events)
    }

    @Test fun aListActionKeepsTheTaskUntilItRanEvenWhenTheUserLeaves() {
        open("star", SettleGoal.Act)
        open("inbox", SettleGoal.Close)
        assertTrue(settle.keeps("first"))
        finishSave()
        assertEquals(listOf("Act saved", "open star", "closed", "open inbox"), events)
    }

    @Test fun everyListActionRunsAndOnlyTheLastRowOpens() {
        open("second")
        open("star", SettleGoal.Act)
        open("third")
        open("delete", SettleGoal.Act)
        finishSave()
        assertEquals(listOf("stay second", "Act saved", "open star", "open delete", "open third"), events)
    }

    @Test fun aRefusedSaveStopsTheListActionAndTheRow() {
        open("star", SettleGoal.Act)
        open("second")
        settle.refused("first")
        drain()
        assertEquals(listOf("Act refused", "stay star", "stay second"), events)
        assertTrue(settle.wasRefused("first"))
    }

    @Test fun discardingTheTaskDropsEveryWaitingStep() {
        open("star", SettleGoal.Act)
        open("second")
        draft = null
        settle.closed()
        assertNull(settle.saved("first"))
        assertEquals(listOf("stay star", "stay second"), events)
    }

    @Test fun aSaveOfAnotherSessionDoesNotRunTheWaitingStep() {
        open("second")
        assertNull(settle.saved("other"))
        settle.refused("other")
        assertTrue(settle.keeps("first"))
    }

    private val link = UserStep.Link("p1")
    private val promote = UserStep.Menu(SavedAction("promote", "Trip"))

    @Test fun theChosenStepRunsBetweenTheListActionsAndTheNextTask() {
        settle.choose("first", promote)
        open("second")
        open("star", SettleGoal.Act)
        open("delete", SettleGoal.Act)
        finishSave()
        assertEquals(listOf("Act saved", "open star", "open delete", "task $promote", "open second"), events)
        assertNull(settle.chosen("first"))
    }

    @Test fun theChosenStepRunsOnceAndOnlyAfterItsSave() {
        settle.choose("first", promote)
        assertTrue(events.isEmpty())
        finishSave()
        finishSave()
        assertEquals(listOf("task $promote"), events)
    }

    private fun runningAfter(menuAction: (PaneSettle) -> Unit): Boolean {
        lateinit var settle: PaneSettle
        var open: OpenDraft? = draft
        settle = PaneSettle({ open }, { false }, { }, { open = null }, { it() }, { it() }, { _, _, _ -> menuAction(settle) }, { }, { _, _ -> })
        settle.choose("first", promote)
        runCatching { settle.saved("first")?.run() }
        return settle.running
    }

    @Test fun aStepIsNotRunningForeverWhenItNeverReportsItsEnd() = assertFalse(runningAfter { })

    @Test fun aStepIsNotRunningForeverWhenItClosesTheTask() = assertFalse(runningAfter { it.closed() })

    @Test fun aStepIsNotRunningForeverWhenItThrows() = assertFalse(runningAfter { error("the action failed") })

    @Test fun aStepIsRunningWhileItStarts() {
        var started = false
        runningAfter { started = it.running }
        assertTrue(started)
    }

    @Test fun aSecondChoiceReplacesTheFirst() {
        for ((earlier, later) in listOf(link to promote, promote to link)) {
            settle.choose("first", earlier)
            settle.choose("first", later)
            assertEquals(later, settle.chosen("first"))
        }
        assertEquals(listOf(link, promote, link), kept)
    }

    @Test fun ofALinkAndTheNextTaskTheLaterTapWins() {
        settle.choose("first", link)
        open("second")
        assertNull(settle.chosen("first"))
        settle.choose("first", link)
        assertEquals(listOf("stay second"), events)
        finishSave()
        assertEquals(listOf("stay second", "task $link"), events)
    }

    @Test fun aRowTappedWhileTheSaveOfALinkRunsWinsOverTheLink() {
        settle.choose("first", link)
        busy = true
        open("second")
        assertNull(settle.chosen("first"))
        busy = false
        finishSave()
        assertEquals(listOf("Keep saved", "open second"), events)
    }

    @Test fun aLinkLeavesTheListActionsAlone() {
        open("star", SettleGoal.Act)
        open("inbox", SettleGoal.Close)
        settle.choose("first", link)
        assertTrue(settle.keeps("first"))
        finishSave()
        assertEquals(listOf("stay inbox", "Act saved", "open star", "task $link"), events)
    }

    @Test fun aTaskWithAChosenStepClosesAfterAPlainSave() {
        settle.choose("first", promote)
        assertFalse(settle.keeps("first", unasked = true))
        settle.choose("first", null)
        assertTrue(settle.keeps("first", unasked = true))
    }

    @Test fun aStepIsChosenForTheOpenTaskOnly() {
        settle.choose("other", link)
        assertNull(settle.chosen("other"))
        settle.choose("first", link)
        assertNull(settle.chosen("other"))
        assertNull(settle.saved("other"))
        settle.refused("other")
        assertEquals(link, settle.chosen("first"))
    }

    @Test fun aSaveRefusedForGoodDropsTheChosenStep() {
        settle.choose("first", promote)
        settle.refused("first")
        assertEquals(listOf(promote, null), kept)
        assertNull(settle.saved("first"))
    }

    @Test fun tryAgainKeepsTheChosenStepAndRunsIt() {
        settle.choose("first", promote)
        open("star", SettleGoal.Act)
        settle.refused("first", tryAgain = true)
        assertEquals(promote, settle.chosen("first"))
        finishSave()
        assertEquals(listOf("Act refused", "stay star", "task $promote"), events)
    }

    @Test fun closingTheTaskDropsTheChosenStep() {
        settle.choose("first", promote)
        settle.closed()
        assertNull(settle.chosen("first"))
        assertNull(settle.saved("first"))
    }

    @Test fun listActionsAreMatchedToTheOpenTaskOrItsProject() {
        fun action(kind: String, id: String = "request", title: String = "", patch: Map<String, String?> = emptyMap()) = FailedAction(kind, id, title, patch = patch)
        assertTrue(action("complete", "task-1").touches("task-1", ""))
        assertTrue(action("contextsAction", title = JSONObject().put("taskIds", JSONArray(listOf("task-9", "task-1"))).toString()).touches("task-1", ""))
        assertTrue(action("somedayMove", patch = mapOf("taskIds" to "task-9,task-1", "sectionId" to null)).touches("task-1", ""))
        assertTrue(action("projectEdit", "project-1").touches("task-1", "project-1"))
        assertFalse(action("complete", "task-2").touches("task-1", ""))
        assertFalse(action("saveDraft", "task-1").touches("task-1", ""))
        assertFalse(action("attachmentLinks", "task-1").touches("task-1", ""))
        assertFalse(action("taskEditorAction", "task-1").touches("task-1", ""))
    }

    @Test fun aListActionSendsTheRevisionThatTheSaveProduced() {
        val saved = SavedRevision("task-1", "3:me:monday", "4:me:tuesday")
        assertEquals(listOf("task-1", "4:me:tuesday"), saved.applied(arrayOf("task-1", "3:me:monday")).toList())
        assertEquals(listOf("task-2", "3:me:monday"), saved.applied(arrayOf("task-2", "3:me:monday")).toList())
        val sent = JSONObject().put("requestId", "request").put("action", JSONObject().put("type", "setTaskStatus").put("taskId", "task-1").put("taskRevision", "3:me:monday"))
        val args = saved.applied(arrayOf("reviewAction", sent.toString()))
        assertEquals("4:me:tuesday", JSONObject(args[1] as String).getJSONObject("action").getString("taskRevision"))
        assertEquals("request", JSONObject(args[1] as String).getString("requestId"))
    }

    @Test fun aBulkActionKeepsTheRevisionsOfTheOtherTasks() {
        val saved = SavedRevision("task-1", "3:me:monday", "4:me:tuesday")
        val sent = JSONObject().put("taskIds", JSONArray(listOf("task-1", "task-2")))
            .put("taskRevisions", JSONObject().put("task-1", "3:me:monday").put("task-2", "3:me:monday"))
        val revisions = JSONObject(saved.applied(arrayOf(sent.toString()))[0] as String).getJSONObject("taskRevisions")
        assertEquals("4:me:tuesday", revisions.getString("task-1"))
        assertEquals("3:me:monday", revisions.getString("task-2"))
    }
}
