package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class RepeatPreviewTest {
    @Test fun theNextDateFollowsTheCalendarHint() =
        assertEquals("Calendar only. Next: Oct 2, 2026.", futureRepeatHint("Calendar only.", "Next: Oct 2, 2026."))

    @Test fun withoutANextDateOnlyTheHintShows() = assertEquals("Calendar only.", futureRepeatHint("Calendar only.", ""))
}
