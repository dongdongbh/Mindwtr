package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class CalendarMonthHeightTest {
    @Test fun anUprightPhoneKeepsSquareDays() {
        assertEquals(50f, monthWeekHeight(dayWidth = 50f, room = 500f, weeks = 6, compact = false), 0f)
        assertEquals(44f / 0.88f, monthWeekHeight(dayWidth = 44f, room = 500f, weeks = 6, compact = true), 0f)
    }

    @Test fun aSidewaysPhoneFitsTheWeeksIntoTheRoomItHas() {
        assertEquals(60f, monthWeekHeight(dayWidth = 120f, room = 300f, weeks = 5, compact = false), 0f)
    }

    @Test fun aVeryLowWindowKeepsWeeksReadableAndScrolls() {
        assertEquals(44f, monthWeekHeight(dayWidth = 120f, room = 150f, weeks = 6, compact = false), 0f)
    }
}
