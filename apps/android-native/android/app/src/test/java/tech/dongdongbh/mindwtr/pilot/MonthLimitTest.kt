package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MonthLimitTest {
    private fun plain(value: JSONObject?): Map<String, Any?>? = value?.let { json -> json.keys().asSequence().associateWith { json.get(it) } }
    private fun month(number: Int, lastChosen: Boolean) =
        JSONObject().put("month", number).put("label", "Jul").put("longLabel", "July").put("selected", lastChosen).put("lastChosen", lastChosen)

    @Test fun theCheckboxAsksCoreToTurnTheLimitOnOrOff() {
        assertEquals(mapOf("kind" to "limitMonths", "enabled" to true), plain(monthLimitToggle(limited = false)))
        assertEquals(mapOf("kind" to "limitMonths", "enabled" to false), plain(monthLimitToggle(limited = true)))
    }

    @Test fun aMonthTapSendsItsNumberAndTheLastChosenMonthSendsNothing() {
        assertEquals(mapOf("kind" to "month", "month" to 7), plain(monthTap(month(7, lastChosen = false))))
        assertNull(monthTap(month(7, lastChosen = true)))
    }
}
