package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ChecklistHideDoneTest {
    private val items = listOf("a" to true, "b" to false, "c" to true, "d" to false)

    private fun checklist() = JSONArray(items.map { (id, done) -> JSONObject().put("id", id).put("title", id.uppercase()).put("isCompleted", done) }).toString()

    private fun viewItems() = items.mapIndexed { index, (id, done) -> JSONObject().put("index", index).put("id", id).put("title", id.uppercase()).put("completed", done) }

    private fun rowRead() = JSONObject().put("items", JSONArray(items.map { (id, done) ->
        JSONObject().put("id", id).put("title", id.uppercase()).put("completed", done).put("inline", JSONArray())
    }))

    @Test fun hidingDoneKeepsOnlyOpenItemsInOrder() {
        assertEquals(listOf("b", "d"), visibleChecklist(viewItems(), true) { it.getBoolean("completed") }.map { it.getString("id") })
        assertEquals(listOf("a", "b", "c", "d"), visibleChecklist(viewItems(), false) { it.getBoolean("completed") }.map { it.getString("id") })
    }

    @Test fun taskViewTickOnTheSecondVisibleItemChangesThatItemInTheFullList() {
        val second = visibleChecklist(viewItems(), true) { it.getBoolean("completed") }[1]
        val sent = currentChecklistEdit(JSONObject().put("kind", "toggle").put("itemId", second.getString("id")), checklist())!!
        assertEquals("toggle", sent.getString("kind"))
        assertEquals(3, sent.getInt("index"))
    }

    @Test fun taskViewDeleteOnTheSecondVisibleItemRemovesThatItemInTheFullList() {
        val second = visibleChecklist(viewItems(), true) { it.getBoolean("completed") }[1]
        val sent = currentChecklistEdit(JSONObject().put("kind", "remove").put("itemId", second.getString("id")), checklist())!!
        assertEquals("remove", sent.getString("kind"))
        assertEquals(3, sent.getInt("index"))
    }

    @Test fun rowTickOnTheSecondVisibleItemTicksOnlyThatItem() {
        val read = rowRead()
        val second = visibleChecklist(shownRowChecklist(read, null), true) { it.completed }[1]
        val pending = RowChecklistPending().apply { tick(second) }
        assertEquals(listOf("a" to true, "b" to false, "c" to true, "d" to true), shownRowChecklist(read, pending).map { it.id to it.completed })
    }

    @Test fun theHideDoneChoiceUsesItsOwnDeviceKey() = assertEquals("mindwtr:view:checklist:hide-done:v1", CHECKLIST_HIDE_DONE_KEY)
}
