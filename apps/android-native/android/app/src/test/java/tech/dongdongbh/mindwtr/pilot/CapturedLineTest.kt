package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class CapturedLineTest {
    @Test fun theLineShowsCoresRelativeTextAndSpeaksTheExactTimeToo() {
        val captured = JSONObject().put("label", "Captured 2 days ago").put("exactLabel", "11/30/2026, 9:15 AM")
        assertEquals(CapturedText("Captured 2 days ago", "Captured 2 days ago, 11/30/2026, 9:15 AM"), capturedText(captured))
    }


    @Test fun aTaskWithoutACaptureTimeShowsNoLine() {
        assertNull(capturedText(null))
        assertNull(capturedText(JSONObject().put("captured", JSONObject.NULL).optJSONObject("captured")))
    }
}
