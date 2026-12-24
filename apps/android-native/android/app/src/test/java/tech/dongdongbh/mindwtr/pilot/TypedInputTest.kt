package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test

class TypedInputTest {
    private fun settled(text: String, core: String, drawn: String = text, coreChanged: Boolean = false, pending: Boolean = false, typing: Boolean = false) =
        settledInput(text, drawn, core, coreChanged, pending, typing)

    @Test fun aNumberOverTheLimitShowsTheAcceptedOneAfterTyping() {
        assertEquals("999", settled("1987654", "999"))
    }

    @Test fun anEmptyNumberStaysEmptyWhileTypingAndSettlesAfterwards() {
        assertEquals("", settled("", "1", typing = true))
        assertEquals("1", settled("", "1"))
    }

    @Test fun anUnansweredNumberWaitsForItsAnswer() {
        assertEquals("1987654", settled("1987654", "12", pending = true))
    }

    @Test fun aDigitTypedAfterTheLastDrawStays() {
        assertEquals("198", settled("198", "19", drawn = "19", coreChanged = true, typing = true))
        assertEquals("198", settled("198", "19", drawn = "19"))
    }

    @Test fun aNumberThatCoreChangedFillsTheField() {
        assertEquals("4", settled("2", "4", coreChanged = true, typing = true))
    }
}
