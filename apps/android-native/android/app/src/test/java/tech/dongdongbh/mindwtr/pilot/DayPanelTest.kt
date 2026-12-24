package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class DayPanelTest {
    private fun steps(from: Float, stops: List<Float>, larger: Boolean) = generateSequence(from) { dayPanelStep(it, stops, larger) }.toList()

    @Test fun largerAndSmallerStepThroughTheHeightsOfTheDrag() {
        val stops = dayPanelStops(collapsed = 0.26f, tallest = 0.9f)
        assertEquals(listOf(0.26f, 0.58f, 0.9f), steps(0.26f, stops, larger = true))
        assertEquals(listOf(0.9f, 0.58f, 0.26f), steps(0.9f, stops, larger = false))
    }

    @Test fun aPanelBetweenTwoHeightsGoesToTheNextOne() {
        val stops = dayPanelStops(collapsed = 0.26f, tallest = 0.9f)
        assertEquals(0.58f, dayPanelStep(0.4f, stops, larger = true))
        assertEquals(0.26f, dayPanelStep(0.4f, stops, larger = false))
    }

    @Test fun aPanelInHalfAWindowStopsAtTheTopOfItsHalf() {
        val stops = dayPanelStops(collapsed = 0.26f, tallest = 0.45f)
        assertEquals(listOf(0.26f, 0.45f), steps(0.26f, stops, larger = true))
        assertNull(dayPanelStep(0.45f, stops, larger = true))
    }

    @Test fun aLowWindowWhoseSmallestPanelIsTheMiddleHeightStepsOnce() {
        val stops = dayPanelStops(collapsed = 0.58f, tallest = 0.9f)
        assertEquals(listOf(0.58f, 0.9f), steps(0.58f, stops, larger = true))
        assertNull(dayPanelStep(0.58f, stops, larger = false))
    }
}
