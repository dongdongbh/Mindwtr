package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test

class LastTapTest {
    private class Post(val at: Long, val block: () -> Unit)

    private class App(var editsPending: Boolean = false) {
        private val posts = mutableListOf<Post>()
        private var now = 0L
        var busy = false
        var saveQueued = false
        var editor: OpenDraft? = OpenDraft("s1", "first", unsaved = true, blocked = false)
        var screen = "inbox"
        val events = mutableListOf<String>()
        val settle: PaneSettle = PaneSettle({ editor }, { busy }, ::saveEditor, ::close, ::whenIdle,
            renewRevision = { then -> if (!perform({ }, then)) then() },
            runChosen = { id, step, ran -> if (step is UserStep.Menu) menu(id, step.action, ran) else { followLink((step as UserStep.Link).target); ran() } },
            keepChosen = {}, log = { _, _ -> })

        fun post(delay: Long, block: () -> Unit) { posts += Post(now + delay, block) }
        fun whenIdle(block: () -> Unit) { if (busy) post(200) { whenIdle(block) } else block() }
        fun perform(ui: () -> Unit, finished: () -> Unit = {}): Boolean {
            if (busy) return false
            busy = true
            post(120) { ui(); busy = false; finished() }
            return true
        }
        fun close() { if (editor != null) events += "close ${editor!!.taskId}"; editor = null; saveQueued = false; settle.closed() }
        fun saveEditor() {
            val open = editor ?: return
            if (editsPending || busy) { saveQueued = true; return }
            perform({
                events += "saved ${open.taskId}"
                val kept = settle.keeps(open.session, unasked = true)
                val steps = settle.saved(open.session)
                if (kept) editor = open.copy(unsaved = false) else close()
                steps?.run()
            })
        }
        fun editsDone() { editsPending = false; if (saveQueued) { saveQueued = false; saveEditor() } }
        fun tapMenu(kind: String) { settle.choose(editor!!.session, UserStep.Menu(SavedAction(kind, null))); saveEditor() }
        fun tapLink(id: String) { settle.choose(editor!!.session, UserStep.Link(id)); saveEditor() }
        fun tapRow(id: String) { if (editor?.taskId != id) settle.request(SettleGoal.Keep) { perform({ if (editor != null) close(); editor = OpenDraft(id, id, false, false); events += "open $id" }) } }
        fun tapRail(to: String) = settle.request(SettleGoal.Close) { screen = to; events += "screen $to" }
        fun followLink(id: String) { close(); settle.request(SettleGoal.Close) { screen = id; events += "screen $id" } }
        fun menu(id: String, action: SavedAction, ran: () -> Unit) = runSavedAction(::whenIdle,
            readRevision = { use -> if (!perform({ }, { use("r") })) use(null) },
            send = {
                when (action.kind) {
                    "promote" -> perform({ events += "promote"; close(); if (!settle.goesOn) whenIdle { settle.request(SettleGoal.Close) { screen = "project"; events += "screen project" } } })
                    "duplicate" -> { if (editor?.taskId == id) close(); perform({ events += "duplicate"; if (!settle.goesOn) whenIdle { tapRow("copy") } }) }
                    else -> perform({ events += action.kind })
                }
            }, ran)
        fun until(end: Long) {
            while (true) {
                val next = posts.filter { it.at <= end }.minByOrNull { it.at } ?: break
                posts -= next; now = next.at; next.block()
            }
            now = end
        }
        val state get() = "editor=${editor?.taskId} screen=$screen"
    }

    private fun check(expected: String, app: App) { app.until(20_000); assertEquals(app.events.toString(), expected, app.state) }

    @Test fun queuedPromoteThenRow() = check("editor=second screen=inbox", App(editsPending = true).apply { tapMenu("promote"); until(50); tapRow("second"); until(100); editsDone() })
    @Test fun queuedDuplicateThenRow() = check("editor=second screen=inbox", App(editsPending = true).apply { tapMenu("duplicate"); until(50); tapRow("second"); until(100); editsDone() })
    @Test fun promoteThenRailWhileTheSaveRuns() = check("editor=null screen=focus", App().apply { tapMenu("promote"); until(50); tapRail("focus") })
    @Test fun duplicateThenRailWhileTheSaveRuns() = check("editor=null screen=focus", App().apply { tapMenu("duplicate"); until(50); tapRail("focus") })
    @Test fun completeThenRailRunsInOrder() { val a = App().apply { tapMenu("complete"); until(50); tapRail("focus"); until(20_000) }; assertEquals("[saved first, close first, complete, screen focus]", a.events.toString()) }
    @Test fun linkThenRail() = check("editor=null screen=focus", App().apply { tapLink("p1"); until(50); tapRail("focus") })
    @Test fun promoteAlone() = check("editor=null screen=project", App().apply { tapMenu("promote") })
}
