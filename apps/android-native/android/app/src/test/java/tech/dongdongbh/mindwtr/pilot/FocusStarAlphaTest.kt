package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class FocusStarAlphaTest {
    @Test fun anUnfocusedStarIsReadableAndADisabledOneIsFainter() {
        assertEquals(0.6f, focusStarAlpha(focused = false, disabled = false), 0f)
        assertEquals(0.38f, focusStarAlpha(focused = false, disabled = true), 0f)
        assertEquals(1f, focusStarAlpha(focused = true, disabled = false), 0f)
    }
}
