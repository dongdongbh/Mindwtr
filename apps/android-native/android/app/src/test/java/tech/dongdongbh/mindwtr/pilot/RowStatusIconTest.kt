package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class RowStatusIconTest {
    @Test fun everyRowShowsTheColoredStatusIconAndNoTextLabelAsIosDoes() {
        assertEquals(listOf("Hidden", "Icon"), RowStatus.entries.map { it.name })
    }

    @Test fun eachStatusShowsItsOwnSymbolSoStatusesDifferWithoutColor() {
        val symbols = mapOf("inbox" to "Inbox", "next" to "ArrowRight", "waiting" to "CirclePause", "someday" to "CircleArrowUp",
            "reference" to "Book", "done" to "Check", "archived" to "Archive")
        assertEquals(symbols, symbols.keys.associateWith { statusIcon(it).name })
    }

    @Test fun anUnknownStatusKeepsTheGenericStatusIcon() {
        assertEquals("CircleDot", statusIcon("cancelled").name)
    }
}
