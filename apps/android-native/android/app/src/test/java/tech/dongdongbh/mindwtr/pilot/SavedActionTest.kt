package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class SavedActionTest {
    private class Shell {
        var busy = false
        val posts = ArrayDeque<() -> Unit>()
        val sent = mutableListOf<String>()

        fun ui(block: () -> Unit) { posts.addLast(block) }

        fun whenIdle(block: () -> Unit) { if (busy) ui { whenIdle(block) } else block() }

        fun perform(work: () -> Unit) {
            if (busy) return
            busy = true
            work()
            ui { busy = false }
        }

        fun drain() {
            repeat(100) { posts.removeFirstOrNull()?.invoke() ?: return }
        }
    }

    private fun Shell.saveThenRun() = perform {
        ui {
            runSavedAction(::whenIdle,
                readRevision = { use -> perform { ui { use("revision-after-save") } } },
                send = { revision -> perform { sent += revision } }, ran = {})
        }
    }

    @Test fun theActionChosenBeforeASaveRunsOnceTheSaveFinishes() {
        val shell = Shell()
        shell.saveThenRun()
        shell.drain()

        assertEquals(listOf("revision-after-save"), shell.sent)
    }

    private val date = JSONObject().put("value", "null").put("label", "").put("hasTime", false).put("dateOnly", "null")
        .put("picker", JSONObject().put("date", "").put("time", "")).put("quickDates", JSONArray())

    private val model = EditorModel.of(JSONObject().put("version", 1).put("id", "t").put("readOnly", false)
        .put("focusStar", JSONObject()).put("draft", JSONObject().put("title", "Task").put("status", "next"))
        .put("layout", JSONObject().put("sections", JSONArray()).put("showSomedaySection", false)
            .put("recurrence", JSONObject().put("dailyInterval", 1).put("monthlyPattern", "date")))
        .put("options", JSONObject().apply {
            listOf("statuses", "priorities", "energyLevels", "recurrences", "timeEstimates", "projects", "sections", "areas", "somedaySections")
                .forEach { put(it, JSONArray()) }
        })
        .put("fields", JSONObject().put("startTime", date).put("dueDate", date).put("reviewAt", date).put("dateIssue", "")
            .put("recurrence", JSONObject()).put("reminders", JSONObject()).put("timeEstimate", JSONObject())
            .put("timeSpent", JSONObject().put("enabled", false))),
        JSONObject().put("checklistBase", JSONArray()))

    private inner class OpenTask(step: UserStep) {
        var editor = TaskEditor.open(model, moreOpen = false).edit(mapOf("title" to "Edited"))
        val ran = mutableListOf<UserStep>()
        val settle: PaneSettle = PaneSettle({ OpenDraft(editor.session, editor.id, unsaved = true, blocked = false) }, { false }, {}, {}, { it() }, { it() },
            runChosen = { _, chosen, done -> ran += chosen; done() }, keepChosen = {}, log = { _, _ -> })

        val stored get() = JSONObject(editor.state(settle.chosen(editor.session)).toString())

        init { settle.choose(editor.session, step) }

        fun refuseSave(message: String) = settle.refused(editor.session, tryAgain = !refusedUnwritten("saveDraft", message))
    }

    private val steps = listOf(COMPLETE_AFTER_SAVE to null, "promote" to "Trip", "expandChecklist" to "Trip", "convertToSection" to null)
        .map { (kind, title) -> UserStep.Menu(SavedAction(kind, title)) } + UserStep.Link(JSONObject().put("kind", "project").put("id", "p1").toString())

    @Test fun theChosenStepWaitsWhileTheSameSaveOffersTryAgain() {
        for (step in steps) for (message in listOf("SAVE_FAILED: disk full", "Core saveDraft timed out", "Core host stopped: saveDraft")) {
            val task = OpenTask(step)
            task.refuseSave(message)
            assertEquals(step, task.settle.chosen(task.editor.session))
            task.settle.saved(task.editor.session)?.run()
            assertEquals(listOf(step), task.ran)
        }
    }

    @Test fun aSaveRefusedForGoodDropsTheChosenStepAndKeepsTheEdits() {
        for (step in steps) for (message in listOf("INVALID_INPUT: title", "TASK_NOT_FOUND: Task not found", "STALE_REVISION: Task changed")) {
            val task = OpenTask(step)
            task.refuseSave(message)
            assertNull(task.settle.chosen(task.editor.session))
            assertNull(TaskEditor.restore(model, task.stored).chosen)
            assertEquals("Edited", task.editor.text("title"))
        }
    }

    @Test fun onlyADifferentSaveDropsTheStepOfTheOneBefore() {
        val owed = FailedAction("saveDraft", "t", "", requestId = "one")
        assertFalse(isAnotherSave(null, owed))
        assertFalse(isAnotherSave(owed, owed))
        assertTrue(isAnotherSave(owed, owed.copy(requestId = "two")))
    }

    @Test fun theChosenStepSurvivesARestartWithItsSave() {
        for (step in steps) assertEquals(step, TaskEditor.restore(model, OpenTask(step).stored).chosen)
    }

    @Test fun choosingAnotherStepReplacesTheFirstInTheStoredDraft() {
        for ((first, second) in listOf(steps.first() to steps.last(), steps.last() to steps.first())) {
            val task = OpenTask(first)
            task.settle.choose(task.editor.session, second)
            assertEquals(listOf(second !is UserStep.Link, second is UserStep.Link), listOf("followAfterSave", "afterSave").map(task.stored::isNull))
            assertEquals(second, TaskEditor.restore(model, task.stored).chosen)
        }
    }

    @Test fun textTypedAfterTheChoiceKeepsTheStepAndAReloadedTaskHasNone() {
        val task = OpenTask(steps.last())
        task.editor = task.editor.edit(mapOf("description" to "Notes")).typed("tags", "#work")
        assertEquals(steps.last(), task.settle.chosen(task.editor.session))
        assertNull(task.settle.chosen(task.editor.reloaded(model).session))
    }
}
