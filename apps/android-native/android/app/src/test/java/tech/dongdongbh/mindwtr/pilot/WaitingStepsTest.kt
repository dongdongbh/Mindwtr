package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test


class WaitingStepsTest {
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

    private class Post(val at: Long, val block: () -> Unit)

    private enum class Save { Nothing, Written }

    private inner class App(private val beside: Boolean = false) {
        private val posts = mutableListOf<Post>()
        private var now = 0L
        private var busy = false
        private var saveQueued = false
        private var revision = 1
        private var savedRevision = 1
        private var editor: TaskEditor? = TaskEditor.open(model, moreOpen = false).edit(mapOf("title" to "Edited"))
        val events = mutableListOf<String>()

        private val settle: PaneSettle = PaneSettle({ editor?.let { OpenDraft(it.session, it.id, it.dirty, blocked = false) } }, { busy }, { saveQueued = true }, ::close, ::whenIdle,
            renewRevision = { then -> if (!perform(then) { savedRevision = revision }) then() },
            runChosen = { _, _, _ -> }, keepChosen = {},
            dropSavedStep = { editor = editor?.withoutStepAfterSave() }, log = { _, _ -> })

        private val afterSave = AfterSave(settle, close = { close() }, follow = ::follow, runMenu = ::runMenu)

        private fun post(delay: Long, block: () -> Unit) { posts += Post(now + delay, block) }

        private fun whenIdle(block: () -> Unit) { if (busy) post(200) { whenIdle(block) } else block() }

        private fun perform(finished: () -> Unit = {}, work: () -> Unit): Boolean {
            if (busy) return false
            busy = true
            post(30) { work(); post(0) { busy = false; finished() } }
            return true
        }

        private fun close() {
            if (editor != null) events += "close"
            editor = null
            settle.closed()
        }

        private fun follow(target: JSONObject) {
            close()
            events += "link ${target.getString("id")}"
        }

        private fun runMenu(id: String, action: SavedAction, ran: () -> Unit) {
            var read = ""
            runSavedAction(::whenIdle,
                readRevision = { use -> if (!perform({ use(read) }) { read = "$revision" }) use(null) },
                send = { sent -> write("menu ${action.kind}", sent.toInt()) }, ran)
        }

        private fun write(name: String, read: Int) {
            if (!perform { if (read == revision) { revision += 1; events += name } else events += "$name lost" }) events += "$name dropped"
        }

        fun tapLink(id: String) { editor = editor?.savingThenOpening(JSONObject().put("kind", "project").put("id", id)); saveQueued = true }
        fun tapMenu(kind: String) { editor = editor?.savingThen(SavedAction(kind, null)); saveQueued = true }
        fun tapList(name: String) = settle.request(SettleGoal.Act, { events += "$name refused" }) { write(name, savedRevision) }
        fun tapTask(name: String) = settle.request(SettleGoal.Keep, { events += "$name refused" }) { perform { events += "open $name" } }
        fun leave(name: String) = settle.request(SettleGoal.Close, { events += "$name refused" }) { events += "leave to $name" }

        fun finishSave(save: Save) {
            val open = editor?.let { if (save == Save.Nothing) it.copy(edited = emptyMap()) else it } ?: return
            editor = open
            val kept = settle.keeps(open.session, unasked = beside && !open.stepAfterSave)
            if (save == Save.Nothing) afterSave.nothingToSave(open, kept)
            else {
                busy = true
                revision += 1
                if (kept) { savedRevision = revision; afterSave.taskKept(open, open) { events += "renew"; editor = open.renewed(model) } }
                else afterSave.taskClosed(open.id, open, open, previewCompletion = false)
                post(0) { busy = false }
            }
            drain()
        }

        private fun drain() {
            while (posts.isNotEmpty()) {
                val next = posts.minBy { it.at }
                posts -= next
                now = next.at
                next.block()
            }
        }
    }

    private val star: App.() -> Unit = { tapList("star") }
    private val delete: App.() -> Unit = { tapList("delete") }
    private val link: App.() -> Unit = { tapLink("p1") }
    private val promote: App.() -> Unit = { tapMenu("promote") }
    private val other: App.() -> Unit = { tapTask("second") }
    private val leave: App.() -> Unit = { leave("settings") }

    private fun check(expected: List<String>, vararg taps: App.() -> Unit) {
        val events = Save.entries.associateWith { save -> App().apply { taps.forEach { it() }; finishSave(save) }.events - "renew" }
        assertEquals(Save.entries.associateWith { expected }, events)
    }

    @Test fun aListActionRunsBeforeTheNextTaskOrTheNextScreen() {
        check(listOf("star", "open second"), star, other)
        check(listOf("star", "open second"), other, star)
        check(listOf("star", "close", "leave to settings"), star, leave)
        check(listOf("star", "close", "leave to settings"), leave, star)
    }

    @Test fun ofTwoWaysToGoOnlyTheLastTapCounts() {
        check(listOf("second refused", "close", "leave to settings"), other, leave)
        check(listOf("settings refused", "open second"), leave, other)
    }

    @Test fun theLinkOrTheMenuActionChosenLastRunsAlone() {
        check(listOf("close", "link p1"), link)
        check(listOf("close", "menu promote"), promote)
        check(listOf("close", "link p1"), promote, link)
        check(listOf("close", "menu promote"), link, promote)
    }

    @Test fun aMenuActionRunsBeforeTheUserLeaves() {
        check(listOf("close", "menu promote", "leave to settings"), promote, leave)
        check(listOf("close", "menu promote", "leave to settings"), leave, promote)
    }

    @Test fun twoListActionsBothRun() {
        check(listOf("star", "delete"), star, delete)
    }

    @Test fun aLinkOpensAfterTheListAction() {
        check(listOf("star", "close", "link p1"), star, link)
        check(listOf("star", "close", "link p1"), link, star)
    }

    @Test fun aMenuActionAndAListActionBothRun() {
        check(listOf("star", "menu promote"), star, promote)
        check(listOf("star", "menu promote"), promote, star)
    }

    @Test fun aMenuActionRunsBeforeTheNextTaskOpens() {
        check(listOf("menu promote", "open second"), promote, other)
        check(listOf("menu promote", "open second"), other, promote)
    }
}
