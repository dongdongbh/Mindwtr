package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class GmailSectionTest {
    private fun config(connected: Boolean) = JSONObject().put("available", true).put("connected", connected)

    @Test fun theSectionStaysHiddenWithoutAConnectedAccountUntilGmailIsReleased() {
        assertFalse(GMAIL_CAPTURE_RELEASED)
        assertFalse(gmailSectionShown(GMAIL_CAPTURE_RELEASED, accountSeen = false, config = null))
        assertFalse(gmailSectionShown(GMAIL_CAPTURE_RELEASED, accountSeen = false, config = config(false)))
        assertTrue(gmailSectionShown(released = true, accountSeen = false, config = config(false)))
    }

    @Test fun aConnectedAccountKeepsTheSectionThroughDisconnect() {
        assertTrue(gmailSectionShown(GMAIL_CAPTURE_RELEASED, accountSeen = false, config = config(true)))
        assertTrue(gmailSectionShown(GMAIL_CAPTURE_RELEASED, accountSeen = true, config = config(false)))
    }
}
