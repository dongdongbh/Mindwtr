package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class StatusChipGridTest {
    private val s23Width = 984
    private val gap = 24

    @Test fun labelsThatFitAThirdKeepRnsThreeColumns() {
        assertEquals(3, fittingColumns(widest = 300, width = s23Width, gap = gap))
    }

    @Test fun aLabelTooWideForAThirdDropsToTwoColumnsInsteadOfTruncating() {
        assertEquals(2, fittingColumns(widest = 381, width = s23Width, gap = gap))
    }

    @Test fun aLabelTooWideForAHalfTakesTheFullRow() {
        assertEquals(1, fittingColumns(widest = 500, width = s23Width, gap = gap))
        assertEquals(1, fittingColumns(widest = 2000, width = s23Width, gap = gap))
    }

    @Test fun theExactFitStillUsesThreeColumns() {
        assertEquals(3, fittingColumns(widest = 312, width = s23Width, gap = gap))
        assertEquals(2, fittingColumns(widest = 313, width = s23Width, gap = gap))
    }
}
