package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class TokenCommitTest {
    @Test fun leavingTheFieldMakesTheTypedWordATokenLikeCore() {
        assertEquals("@home, @work" to "", typedEdit(listOf("@home"), "work,", '@'))
        assertEquals("@home, @two words" to "", typedEdit(listOf("@home"), "two words,", '@'))
        assertEquals("#idea" to "", typedEdit(emptyList(), "idea,", '#'))
        assertEquals("@home" to "", typedEdit(listOf("@home"), "@,", '@'))
    }
}
