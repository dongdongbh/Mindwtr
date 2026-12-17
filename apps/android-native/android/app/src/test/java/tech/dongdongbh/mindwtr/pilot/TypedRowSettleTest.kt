package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test


class TypedRowSettleTest {
    private val date = JSONObject().put("value", "null").put("label", "").put("hasTime", false).put("dateOnly", "null")
        .put("picker", JSONObject().put("date", "").put("time", "")).put("quickDates", JSONArray())

    private fun model(assignedTo: String?, contexts: List<String> = emptyList()) = EditorModel.of(JSONObject().put("version", 1).put("id", "t").put("readOnly", false)
        .put("focusStar", JSONObject())
        .put("draft", JSONObject().put("title", "Task").put("assignedTo", assignedTo ?: JSONObject.NULL).put("contexts", JSONArray(contexts)))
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

    private val opened = TaskEditor.open(model(null), moreOpen = true)

    private fun typed(editor: TaskEditor, field: String, text: String, draftValue: String) =
        editor.typed(field, text).resolve(field, text, draftValue)

    @Test fun aResolvedAssigneeQueuesOneViewRefreshSoItsRowShowsTheName() {
        val assigned = typed(opened, "assignedTo", "Alex", "Alex")
        val settled = assigned.typedRowsSettled()
        assertEquals(listOf(""), settled.pending.map { it.edit })
        assertSame(settled, settled.typedRowsSettled())
    }

    @Test fun theRefreshReplyEndsTheSettle() {
        val assigned = typed(opened, "assignedTo", "Alex", "Alex")
        val replied = assigned.viewed(model("Alex"), assigned.fullDraft())
        assertSame(replied, replied.typedRowsSettled())
    }

    @Test fun anUnresolvedAssigneeWaitsForItsResolve() {
        val typing = opened.typed("assignedTo", "Al")
        assertSame(typing, typing.typedRowsSettled())
    }

    @Test fun inlineTokenFieldsNeverQueueARefresh() {
        val tagged = typed(opened, "contexts", "@home", "@home")
        assertSame(tagged, tagged.typedRowsSettled())
    }

    @Test fun aQueuedEditAlreadyRefreshesTheView() {
        val assigned = typed(opened, "assignedTo", "Alex", "Alex").queued(JSONObject().put("type", "fields").put("patch", JSONObject()).toString(), null)
        assertSame(assigned, assigned.typedRowsSettled())
    }
}
