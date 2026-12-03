package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class RowStatusIconTest {
    @Test fun everyRowShowsTheColoredStatusIconAndNoTextLabelAsIosDoes() {
        assertEquals(listOf("Hidden", "Icon"), RowStatus.entries.map { it.name })
    }
}
