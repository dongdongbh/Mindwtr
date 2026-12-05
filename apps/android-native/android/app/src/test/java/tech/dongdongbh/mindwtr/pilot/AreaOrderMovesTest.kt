package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
}
