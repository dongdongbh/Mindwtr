package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class RowChecklistTest {
    private fun read(vararg items: Triple<String, String, Boolean>) = JSONObject().put("items", JSONArray(items.map { (id, title, done) ->
        JSONObject().put("id", id).put("title", title).put("completed", done).put("inline", JSONArray().put(JSONObject().put("type", "text").put("text", title)))
    }))

    @Test fun aTickShowsAtOnceOnTheItemWithThatIdBeforeTheWrite() {
        val pending = RowChecklistPending().apply { completed["b"] = true }
        val shown = shownRowChecklist(read(Triple("a", "Bread", false), Triple("b", "Milk", false)), pending)
        assertEquals(listOf("a" to false, "b" to true), shown.map { it.id to it.completed })
    }

    @Test fun anAddedItemShowsAtTheEndOnceEvenWhenTheReadAlreadyHasIt() {
        val pending = RowChecklistPending().apply { added += "c" to "Eggs"; added += "a" to "Bread again" }
        val shown = shownRowChecklist(read(Triple("a", "Bread", false)), pending)
        assertEquals(listOf("Bread", "Eggs"), shown.map { it.title })
        assertEquals(listOf(false, false), shown.map { it.completed })
    }

    @Test fun ticksWithinTheFlushWindowGoOutAsOneEdit() {
        val pending = RowChecklistPending().apply { completed["a"] = true; completed["b"] = true; completed["a"] = false; added += "c" to "Eggs" }
        val input = rowChecklistEditInput("t1", pending)
        assertEquals("t1", input.getString("taskId"))
        assertEquals(mapOf("a" to false, "b" to true), input.getJSONObject("completed").let { json -> json.keys().asSequence().associateWith { json.getBoolean(it) } })
        assertEquals("Eggs", input.getJSONArray("added").getJSONObject(0).getString("title"))
        assertEquals(200L, ROW_CHECKLIST_FLUSH_MS)
    }

    @Test fun noPendingEditShowsTheReadAsIs() {
        assertEquals(listOf("a" to true), shownRowChecklist(read(Triple("a", "Bread", true)), null).map { it.id to it.completed })
    }

    private class Clock {
        var now = 0L
        val timers = mutableMapOf<String, Pair<Long, () -> Unit>>()
        val sends = mutableListOf<Pair<String, () -> JSONObject?>>()
        val sentPayloads = mutableListOf<JSONObject>()
        val edits = RowChecklistEdits({ key, delay, run -> timers[key] = now + delay to run }, { key -> timers.remove(key) },
            { taskId, payload -> sends += taskId to payload }, {})
        fun advance(ms: Long) {
            now += ms
            timers.entries.filter { it.value.first <= now }.map { it.key }.forEach { key -> timers.remove(key)?.second?.invoke() }
        }
        fun runSends() { val ready = sends.toList(); sends.clear(); ready.forEach { (_, payload) -> payload()?.let(sentPayloads::add) } }
    }

    private fun JSONObject.ticks() = getJSONObject("completed").let { json -> json.keys().asSequence().associateWith { json.getBoolean(it) } }

    @Test fun twoTicksInside200MsMakeOneSend() {
        val clock = Clock()
        clock.edits.edit("t1") { it.completed["a"] = true }
        clock.advance(150)
        clock.edits.edit("t1") { it.completed["b"] = true }
        clock.advance(150)
        assertEquals(0, clock.sends.size)
        clock.advance(60)
        clock.runSends()
        assertEquals(listOf(mapOf("a" to true, "b" to true)), clock.sentPayloads.map { it.ticks() })
    }

    @Test fun twoTicksAcross200MsMakeTwoSendsInOrder() {
        val clock = Clock()
        clock.edits.edit("t1") { it.completed["a"] = true }
        clock.advance(250)
        clock.runSends()
        clock.edits.edit("t1") { it.completed["a"] = false }
        clock.advance(250)
        assertEquals("a second send waits while the first is in flight", 0, clock.sends.size)
        clock.edits.settled("t1", RowChecklistOutcome.Written)
        clock.runSends()
        assertEquals(listOf(mapOf("a" to true), mapOf("a" to false)), clock.sentPayloads.map { it.ticks() })
    }

    @Test fun aTickMadeWhileTheEditWaitsToGoOutJoinsIt() {
        val clock = Clock()
        clock.edits.edit("t1") { it.completed["a"] = true }
        clock.advance(250)
        clock.edits.edit("t1") { it.completed["b"] = true }
        clock.advance(250)
        clock.runSends()
        assertEquals(listOf(mapOf("a" to true, "b" to true)), clock.sentPayloads.map { it.ticks() })
    }

    @Test fun anOwedSendIsNotShownAsWrittenAndARefusedOneIsDropped() {
        val clock = Clock()
        clock.edits.edit("t1") { it.completed["a"] = true }
        clock.advance(250)
        clock.runSends()
        assertEquals(mapOf("a" to true), clock.edits.shown("t1")?.completed)
        assertEquals(null, clock.edits.settled("t1", RowChecklistOutcome.Owed))
        assertEquals(null, clock.edits.shown("t1"))
        assertEquals(mapOf("a" to true), clock.edits.settled("t1", RowChecklistOutcome.Written)?.completed)
        clock.edits.edit("t1") { it.completed["b"] = true }
        clock.advance(250)
        clock.runSends()
        assertEquals(null, clock.edits.settled("t1", RowChecklistOutcome.Dropped))
        assertEquals(null, clock.edits.shown("t1"))
    }

    private fun Clock.add(id: String, title: String) = edits.edit("t1") { it.added += id to title }

    private fun Clock.sendAndDrop() {
        advance(250)
        runSends()
        edits.settled("t1", RowChecklistOutcome.Dropped)
    }

    @Test fun droppedTitlesComeBackOneByOneInTheOrderTheyWereTyped() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.add("b", "Milk")
        clock.sendAndDrop()
        clock.add("c", "Eggs")
        clock.sendAndDrop()
        assertEquals(listOf("Bread", "Milk", "Eggs", null), List(4) { clock.edits.nextRefusedTitle("t1", emptySet()) })
    }

    @Test fun aTitleDroppedWhileAnotherWaitsDoesNotTouchTheWaitingOne() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.advance(250)
        clock.runSends()
        clock.add("b", "Milk")
        clock.edits.settled("t1", RowChecklistOutcome.Dropped)
        assertEquals("Bread", clock.edits.nextRefusedTitle("t1", emptySet()))
        assertEquals(null, clock.edits.nextRefusedTitle("t1", emptySet()))
        assertEquals(listOf("b" to "Milk"), clock.edits.shown("t1")?.added)
    }

    @Test fun theErrorOfARefusedItemStaysWhenAnotherItemIsSavedRightAfterIt() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.advance(250)
        clock.runSends()
        clock.add("b", "Milk")
        clock.edits.settled("t1", RowChecklistOutcome.Dropped, "Not saved")
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Written)
        assertEquals("before the text is back", "Not saved", clock.edits.problem("t1"))
        assertEquals("Bread", clock.edits.nextRefusedTitle("t1", emptySet()))
        clock.add("c", "Eggs")
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Written)
        assertEquals("while the text is in the field", "Not saved", clock.edits.problem("t1"))
        clock.edits.problemHandled("t1")
        assertEquals(null, clock.edits.problem("t1"))
    }

    @Test fun everyReturnedItemShowsItsOwnError() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Dropped, "First")
        clock.add("b", "Milk")
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Dropped, "Second")
        assertEquals("Bread" to "First", clock.edits.nextRefusedTitle("t1", emptySet()) to clock.edits.problem("t1"))
        clock.edits.problemHandled("t1")
        assertEquals("Milk" to "Second", clock.edits.nextRefusedTitle("t1", emptySet()) to clock.edits.problem("t1"))
        assertEquals(null, clock.edits.problem("t2"))
    }

    @Test fun clearingAReturnedItemBringsTheNextOneAMomentLater() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.add("b", "Milk")
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Dropped, "Not saved")
        val shown = mutableListOf(clock.edits.nextRefusedTitle("t1", emptySet()))
        val showNext = { shown += clock.edits.nextRefusedTitle("t1", emptySet()) }
        clock.edits.cleared("t1", showNext)
        clock.advance(ROW_CHECKLIST_NEXT_REFUSED_MS - 1)
        assertEquals("a held Backspace must not reach the next item", listOf("Bread"), shown.toList())
        clock.advance(1)
        assertEquals(listOf("Bread", "Milk"), shown.toList())
        assertEquals("Not saved", clock.edits.problem("t1"))
        clock.edits.cleared("t1", showNext)
        clock.advance(5_000)
        assertEquals(listOf("Bread", "Milk"), shown.toList())
        assertEquals(null, clock.edits.problem("t1"))
    }

    @Test fun theErrorOfARefusedTickGoesWithTheNextSavedEdit() {
        val clock = Clock()
        clock.edits.edit("t1") { it.completed["a"] = true }
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Dropped, "Not saved")
        assertEquals("Not saved", clock.edits.problem("t1"))
        clock.edits.edit("t1") { it.completed["a"] = true }
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Written)
        assertEquals(null, clock.edits.problem("t1"))
    }

    @Test fun anOwedTitleThatTheSavedListHasDoesNotComeBack() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.add("b", "Milk")
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Owed)
        assertEquals("an owed title is still on its way", null, clock.edits.nextRefusedTitle("t1", emptySet()))
        clock.edits.settled("t1", RowChecklistOutcome.Dropped)
        assertEquals("Milk", clock.edits.nextRefusedTitle("t1", setOf("a")))
        assertEquals(null, clock.edits.nextRefusedTitle("t1", emptySet()))
    }

    @Test fun aWrittenTitleAndAnotherTasksTitleDoNotComeBack() {
        val clock = Clock()
        clock.add("a", "Bread")
        clock.advance(250)
        clock.runSends()
        clock.edits.settled("t1", RowChecklistOutcome.Written)
        assertEquals(null, clock.edits.nextRefusedTitle("t1", emptySet()))
        clock.add("b", "Milk")
        clock.sendAndDrop()
        assertEquals(null, clock.edits.nextRefusedTitle("t2", emptySet()))
        assertEquals("Milk", clock.edits.nextRefusedTitle("t1", emptySet()))
    }
}
