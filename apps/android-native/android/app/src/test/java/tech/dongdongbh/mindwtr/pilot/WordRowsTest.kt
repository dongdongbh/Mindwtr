package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class WordRowsTest {
    @Test fun buttonsStandSideBySideWhileTheLongestWordFits() {
        assertEquals(2, columnsForWords(room = 260f, widestItem = 125f, gap = 10f, most = 2))
        assertEquals(4, columnsForWords(room = 340f, widestItem = 80f, gap = 4f, most = 4))
    }

    @Test fun aLongerWordGetsMoreRoomInsteadOfBreaking() {
        assertEquals(1, columnsForWords(room = 260f, widestItem = 126f, gap = 10f, most = 2))
        assertEquals(3, columnsForWords(room = 340f, widestItem = 90f, gap = 4f, most = 4))
        assertEquals(1, columnsForWords(room = 200f, widestItem = 400f, gap = 4f, most = 4))
    }

    @Test fun aWordAloneInItsPlaceShrinksOnlyAsMuchAsItMust() {
        assertEquals(1f, fitFactor(needed = 160f, room = 160f), 0f)
        assertEquals(0.784f, fitFactor(needed = 200f, room = 160f), 0.001f)
    }

    @Test fun buttonsMeantToStandAloneStayAlone() = assertEquals(1, columnsForWords(room = 900f, widestItem = 10f, gap = 10f, most = 1))
}
