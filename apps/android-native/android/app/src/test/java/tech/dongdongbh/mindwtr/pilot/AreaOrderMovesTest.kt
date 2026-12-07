package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class AreaOrderMovesTest {
    private val order = listOf("home", "work", "garden")

    @Test fun aMiddleAreaMovesUpItselfAndDownByLiftingTheNextArea() {
        val (up, down) = areaMoveIntents(order, "work")
        assertEquals("moveUp" to "work", up?.let { it.getString("kind") to it.getString("areaId") })
        assertEquals("moveUp" to "garden", down?.let { it.getString("kind") to it.getString("areaId") })
    }

    @Test fun theFirstAreaCannotMoveUpAndTheLastCannotMoveDown() {
        assertNull(areaMoveIntents(order, "home").first)
        assertNull(areaMoveIntents(order, "garden").second)
    }

    @Test fun anAreaMissingFromCoresOrderOffersNoMove() {
        assertEquals(null to null, areaMoveIntents(order, "gone"))
    }

    @Test fun onlyAreasWithASavedColorOfferColorNone() {
        val areas = listOf(JSONObject().put("id", "home").put("color", "#ef4444"), JSONObject().put("id", "work").put("color", JSONObject.NULL))
        assertEquals(setOf("home"), coloredAreaIds(areas))
    }

    @Test fun colorNoneSendsCoresAreaColorWriteWithANullColor() {
        val input = clearAreaColorInput("home")
        assertEquals(setOf("areaId", "color"), input.keys().asSequence().toSet())
        assertEquals("home", input.getString("areaId"))
        assertTrue(input.isNull("color"))
    }
}
