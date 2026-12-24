package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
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

    private inner class OpenTask(chosen: TaskEditor) {
        var editor = chosen
        private val settle = PaneSettle({ OpenDraft("session", "t", unsaved = true, blocked = false) }, { false }, {}, {}, { it() }, { it() }, { _, _, _ -> }, {},
            dropSavedStep = { editor = editor.withoutStepAfterSave() }, log = { _, _ -> })

        fun refuseSave(message: String) = settle.refused("session", tryAgain = !refusedUnwritten("saveDraft", message))
    }

    private val edited = TaskEditor.open(model, moreOpen = false).edit(mapOf("title" to "Edited"))
    private val link = JSONObject().put("kind", "project").put("id", "p1")
    private val chosen = listOf(COMPLETE_AFTER_SAVE to null, "promote" to "Trip", "expandChecklist" to "Trip", "convertToSection" to null)
        .map { (kind, title) -> edited.savingThen(SavedAction(kind, title)) } + edited.savingThenOpening(link)

    @Test fun theChosenStepWaitsWhileTheSameSaveOffersTryAgain() {
        for (choice in chosen) for (message in listOf("SAVE_FAILED: disk full", "Core saveDraft timed out", "Core host stopped: saveDraft")) {
            val task = OpenTask(choice)
            task.refuseSave(message)
            assertEquals(choice, task.editor)
        }
    }

    @Test fun aSaveRefusedForGoodDropsTheChosenStepAndKeepsTheEdits() {
        for (choice in chosen) for (message in listOf("INVALID_INPUT: title", "TASK_NOT_FOUND: Task not found", "STALE_REVISION: Task changed")) {
            val task = OpenTask(choice)
            task.refuseSave(message)
            assertFalse(task.editor.stepAfterSave)
            assertEquals("Edited", task.editor.text("title"))
        }
    }

    @Test fun aDifferentSaveDropsTheStepOfTheOneBefore() {
        val owed = FailedAction("saveDraft", "t", "", requestId = "one")
        for (choice in chosen) {
            assertSame(choice, choice.startingSave(null, owed))
            assertSame(choice, choice.startingSave(owed, owed))
            assertFalse(choice.startingSave(owed, owed.copy(requestId = "two")).stepAfterSave)
        }
    }

    @Test fun theChosenStepSurvivesARestartWithItsSave() {
        for (choice in chosen) {
            val restored = TaskEditor.restore(model, JSONObject(choice.state().toString())).editor
            assertEquals(choice.afterSave, restored.afterSave)
            assertEquals(choice.followAfterSave, restored.followAfterSave)
        }
    }

    @Test fun choosingAnotherStepReplacesTheFirst() {
        assertNull(edited.savingThenOpening(link).savingThen(SavedAction("promote", "Trip")).followAfterSave)
        assertNull(edited.savingThen(SavedAction("promote", "Trip")).savingThenOpening(link).afterSave)
    }
}
