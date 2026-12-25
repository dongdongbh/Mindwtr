package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JalaliCalendarTest {
    private val sunday = 0
    private val saturday = 6
    private val names = JalaliNames.of(JSONObject("""{"weekStart":6,"months":["Farvardin","Ordibehesht","Khordad","Tir","Mordad","Shahrivar","Mehr","Aban","Azar","Dey","Bahman","Esfand"],
        "weekdays":["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"],"weekdaysShort":["Su","Mo","Tu","We","Th","Fr","Sa"]}"""))!!

    private fun saved(year: Int, month: Int, day: Int) = isoDay(JalaliMonth(year, month).firstDay + day - 1)

    @Test fun nowruzIsTheFirstDayOfFarvardin() {
        assertEquals("2026-03-21", saved(1405, 1, 1))
        assertEquals("2025-03-21", saved(1404, 1, 1))
        assertEquals("2024-03-20", saved(1403, 1, 1))
        assertEquals("2021-03-21", saved(1400, 1, 1))
        assertEquals(JalaliDate(1405, 1, 1), jalaliDate(epochDay("2026-03-21")!!))
        assertEquals(JalaliDate(1404, 12, 29), jalaliDate(epochDay("2026-03-20")!!))
    }

    @Test fun esfandHasThirtyDaysOnlyInALeapYear() {
        assertEquals(30, JalaliMonth(1403, 12).length)
        assertEquals("2025-03-20", saved(1403, 12, 30))
        assertEquals(JalaliDate(1403, 12, 30), jalaliDate(epochDay("2025-03-20")!!))
        assertEquals(29, JalaliMonth(1404, 12).length)
        assertEquals(listOf(1375, 1379, 1383, 1387, 1391, 1395, 1399, 1403, 1408, 1412, 1416, 1420), (1372..1420).filter { JalaliMonth(it, 12).length == 30 })
    }

    @Test fun theLastDayOfEachMonthLengthIsSaved() {
        assertEquals(31, JalaliMonth(1405, 6).length)
        assertEquals("2026-09-22", saved(1405, 6, 31))
        assertEquals(30, JalaliMonth(1405, 11).length)
        assertEquals("2027-02-19", saved(1405, 11, 30))
        assertEquals(29, JalaliMonth(1405, 12).length)
        assertEquals("2027-03-20", saved(1405, 12, 29))
    }

    @Test fun everyDayOfThePickerRangeComesBackAsItself() {
        for (day in PICKER_DAYS) {
            val date = jalaliDate(day)
            assertEquals(day, JalaliMonth(date.year, date.month).firstDay + date.day - 1)
            assertEquals(day, epochDay(isoDay(day)))
        }
        assertEquals("1900-01-01", isoDay(PICKER_DAYS.first))
        assertEquals("2100-12-31", isoDay(PICKER_DAYS.last))
    }

    @Test fun monthsStepAcrossTheYear() {
        assertEquals(JalaliMonth(1406, 1), JalaliMonth(1405, 12) + 1)
        assertEquals(JalaliMonth(1404, 12), JalaliMonth(1405, 1) + -1)
    }

    @Test fun anEmptyDateOpensOnToday() {
        val today = epochDay("2026-12-25")!!
        assertNull(epochDay(null))
        assertNull(epochDay(""))
        assertEquals(today, openingDay(null, today, PICKER_DAYS))
        assertEquals(today, openingDay("", today, PICKER_DAYS))
        assertEquals(epochDay("2026-03-21"), openingDay("2026-03-21", today, PICKER_DAYS))
    }

    @Test fun theFocusMenuLimitsHoldTheOpeningDay() {
        val today = epochDay("2026-12-25")!!
        val limits = pickerDays("2026-12-26", "2026-12-30")
        assertEquals("2026-12-26", isoDay(openingDay(null, today, limits)))
        assertEquals("2026-12-30", isoDay(limits.last))
        assertEquals(PICKER_DAYS.last, pickerDays("2026-12-26", null).last)
        assertFalse(today in limits)
    }

    @Test fun theGridFollowsTheWeekStart() {
        assertEquals("Saturday", names.weekday(epochDay("2026-03-21")!!))
        val farvardin = JalaliMonth(1405, 1)
        assertEquals(epochDay("2026-03-21"), monthCells(farvardin, saturday)[0])
        assertEquals(epochDay("2026-03-21"), monthCells(farvardin, sunday)[6])
        val ordibehesht = JalaliMonth(1405, 2)
        assertEquals("2026-04-21", isoDay(ordibehesht.firstDay))
        assertEquals(3, monthCells(ordibehesht, saturday).indexOf(ordibehesht.firstDay))
        assertTrue(monthCells(ordibehesht, saturday).take(3).all { it == null })
        assertEquals(42, monthCells(ordibehesht, saturday).size)
        assertEquals(31, monthCells(ordibehesht, saturday).count { it != null })
        assertEquals(listOf("Sa", "Su", "Mo", "Tu", "We", "Th", "Fr"), names.weekdaysFromStart())
    }

    @Test fun talkBackHearsTheWholeDate() {
        assertEquals("Saturday 1 Farvardin 1405", names.spoken(epochDay("2026-03-21")!!))
        assertEquals("Farvardin 1405", names.title(JalaliMonth(1405, 1)))
    }

    @Test fun theGregorianCalendarHasNoNames() {
        assertNull(JalaliNames.of(null))
    }
}
