package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class NewAreaTest {
    private fun options(vararg areas: Pair<String, String>) = JSONObject().put("areas", JSONArray().apply {
        for ((id, label) in areas) put(JSONObject().put("id", id).put("label", label))
    })

    @Test fun theNewAreaSheetSavesOnlyAfterCoreFindsTheNameFree() {
        assertFalse(NewAreaDraft(name = "Home").canSave)
        assertFalse(NewAreaDraft(name = "Home", check = JSONObject("""{"nameTaken":true,"saveDisabled":true}""")).canSave)
        assertFalse(NewAreaDraft(name = "  ", check = JSONObject("""{"saveDisabled":false}""")).canSave)
        assertTrue(NewAreaDraft(name = "Home", check = JSONObject("""{"nameTaken":false,"saveDisabled":false}""")).canSave)
    }

    @Test fun aNewAreaFromTheAreaPickerGoesToItsProjectByTheRequestId() {
        val assignment = NewAreaAssignment("p1", "0B1C2D3E-0000-4000-8000-000000000001", "Garden")
        val area = assignment.area(options("w" to "Work", "0b1c2d3e-0000-4000-8000-000000000001" to "Garden"))
        assertEquals("0b1c2d3e-0000-4000-8000-000000000001", area?.getString("id"))
    }

    @Test fun aRestoredAreaWithTheSameNameIsFoundByName() {
        val assignment = NewAreaAssignment("p1", "0b1c2d3e-0000-4000-8000-000000000001", "Garden")
        assertEquals("old", assignment.area(options("w" to "Work", "old" to "garden"))?.getString("id"))
        assertNull(assignment.area(options("w" to "Work")))
    }
}
