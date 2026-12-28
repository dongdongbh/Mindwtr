package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test

class ProcessInboxDraftInputTest {
    private fun title(text: String, core: String, drawn: String = text, pending: Boolean = false, typing: Boolean = true) =
        shownDraft(text, drawn, core, pending, typing, emptiesWhileTyping = false)
    private fun token(text: String, core: String, drawn: String = text, pending: Boolean = false, typing: Boolean = true) =
        shownDraft(text, drawn, core, pending, typing, emptiesWhileTyping = true)

    @Test fun aFocusedTitleKeepsItsTextWhateverCoreReturns() {
        assertEquals("Call Anna ", title("Call Anna ", "Call Anna"))
        assertEquals("Call Anna", title("Call Anna", ""))
    }

    @Test fun aTitleTakesCoresTextOnceTheFocusIsGone() {
        assertEquals("Call Anna", title("Call Anna ", "Call Anna", typing = false))
        assertEquals("Call Anna ", title("Call Anna ", "Call", pending = true, typing = false))
    }

    @Test fun aFocusedTokenFieldEmptiesOnceCoreAddedItsText() {
        assertEquals("@kitchen", token("@kitchen", "", pending = true))
        assertEquals("", token("@kitchen", ""))
        assertEquals("@garden", token("@garden", "", drawn = "@garde"))
    }

    @Test fun aFocusedTokenFieldKeepsSpacesAndCommas() {
        assertEquals("home ", token("home ", "home"))
        assertEquals("home,work", token("home,work", "home"))
        assertEquals(" ", token(" ", ""))
    }
}
