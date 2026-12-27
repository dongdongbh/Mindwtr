package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureFocusChipTest {
    private fun focus(enabled: Boolean, spoken: String) = JSONObject().put("label", "Focus").put("enabled", enabled).put("accessibilityLabel", spoken)

    @Test fun aFullFocusIsNamedBeforeItsReason() {
        assertEquals("Focus. Max 5 focus item(s)", focusChipDescription(focus(false, "Max 5 focus item(s)")))
    }

    @Test fun anAvailableFocusKeepsItsOwnWords() {
        assertEquals("Add to today's focus", focusChipDescription(focus(true, "Add to today's focus")))
    }
}
