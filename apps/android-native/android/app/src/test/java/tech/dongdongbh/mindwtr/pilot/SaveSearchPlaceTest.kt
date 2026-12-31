package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SaveSearchPlaceTest {
    @Test fun aShortButtonStaysBesideTheField() {
        assertFalse(saveSearchGoesBelow(width = 360f, saveWidth = 78f, fontScale = 1f))
        assertFalse(saveSearchGoesBelow(width = 800f, saveWidth = 370f, fontScale = 2f))
    }

    @Test fun aLongButtonGoesBelowBeforeItHidesTheTypedText() {
        assertTrue(saveSearchGoesBelow(width = 360f, saveWidth = 184f, fontScale = 1f))
        assertTrue(saveSearchGoesBelow(width = 360f, saveWidth = 156f, fontScale = 2f))
    }
}
