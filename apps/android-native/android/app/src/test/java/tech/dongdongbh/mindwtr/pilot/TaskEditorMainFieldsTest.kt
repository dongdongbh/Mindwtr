package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class TaskEditorMainFieldsTest {
    private val date = JSONObject().put("value", "null").put("label", "").put("hasTime", false).put("dateOnly", "null")
        .put("picker", JSONObject().put("date", "").put("time", "")).put("quickDates", JSONArray())

    private fun model(main: List<String>?) = EditorModel.of(JSONObject().put("version", 1).put("id", "t").put("readOnly", false)
        .put("focusStar", JSONObject()).put("draft", JSONObject().put("title", "Task"))
        .put("layout", JSONObject().put("sections", JSONArray()).put("showSomedaySection", false)
            .put("recurrence", JSONObject().put("dailyInterval", 1).put("monthlyPattern", "date"))
            .apply { main?.let { put("mainFields", JSONArray(it)) } })
        .put("options", JSONObject().apply {
            listOf("statuses", "priorities", "energyLevels", "recurrences", "timeEstimates", "projects", "sections", "areas", "somedaySections")
                .forEach { put(it, JSONArray()) }
        })
        .put("fields", JSONObject().put("startTime", date).put("dueDate", date).put("reviewAt", date).put("dateIssue", "")
            .put("recurrence", JSONObject()).put("reminders", JSONObject()).put("timeEstimate", JSONObject())
            .put("timeSpent", JSONObject().put("enabled", false))),
        JSONObject().put("checklistBase", JSONArray()))

    private val opened = model(listOf("description", "status", "checklist"))

    @Test fun theSplitIsFixedWhenTheTaskOpens() {
        val editor = TaskEditor.open(opened, moreOpen = true)
        assertEquals(setOf("description", "status", "checklist"), editor.main)
        assertEquals(setOf("description", "status", "checklist"), editor.viewed(model(listOf("description", "status", "dueDate", "checklist")), emptyMap()).main)
    }

    @Test fun aValueSetWhileMoreFieldsIsClosedJoinsTheMainScreenAndStaysWhenCleared() {
        val editor = TaskEditor.open(opened, moreOpen = false)
        val tagged = editor.viewed(model(listOf("description", "status", "tags", "checklist")), emptyMap())
        assertTrue(tagged.main!!.contains("tags"))
        assertTrue(tagged.viewed(opened, emptyMap()).main!!.contains("tags"))
    }

    @Test fun closingMoreFieldsKeepsTheFieldsFilledInsideItOnTheMainScreen() {
        val filled = TaskEditor.open(opened, moreOpen = true).viewed(model(listOf("description", "status", "dueDate", "checklist")), emptyMap())
        assertFalse(filled.main!!.contains("dueDate"))
        val closed = filled.withMoreFields(false)
        assertFalse(closed.moreOpen)
        assertTrue(closed.main!!.contains("dueDate"))
        assertTrue(closed.withMoreFields(true).moreOpen)
    }

    @Test fun aRestoredDraftKeepsItsSplitAndOldTabStateStillOpens() {
        val editor = TaskEditor.open(opened, moreOpen = false).viewed(model(listOf("description", "status", "tags", "checklist")), emptyMap())
        val restored = TaskEditor.restore(opened, editor.state()).editor
        assertEquals(editor.main, restored.main)
        assertFalse(restored.moreOpen)

        val oldForm = editor.state().apply { remove("main"); remove("moreOpen"); put("tab", "task") }
        assertEquals(setOf("description", "status", "checklist"), TaskEditor.restore(opened, oldForm).editor.main)
        assertTrue(TaskEditor.restore(opened, oldForm).editor.moreOpen)
        assertFalse(TaskEditor.restore(opened, oldForm.put("tab", "view")).editor.moreOpen)
    }

    @Test fun aModelWithoutTheSplitShowsEveryFieldOnTheMainScreen() {
        assertEquals(null, model(null).mainFields)
    }
}
