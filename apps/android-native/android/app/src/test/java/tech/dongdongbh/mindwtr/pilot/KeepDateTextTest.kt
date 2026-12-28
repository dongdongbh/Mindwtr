package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KeepDateTextTest {
    private val due = JSONObject().put("kind", "due").put("label", "Due Date").put("value", "Jan 1, 2027").put("tone", "default")

    @Test fun aDetectedDateOffersItsWordsAndItsSpokenName() {
        val keep = keepDateText(JSONObject(due.toString()).put("keepAsText", JSONObject().put("text", "on Friday").put("label", "Keep “on Friday” as text")))!!
        assertEquals("Keep “on Friday” as text", keep.label)
        assertEquals(setOf("type", "value"), keep.edit.keys().asSequence().toSet())
        assertEquals("keepDateText", keep.edit.getString("type"))
        assertEquals("on Friday", keep.edit.getString("value"))
    }

    @Test fun aTypedOrPickedDateHasNoButton() = assertNull(keepDateText(due))
}
