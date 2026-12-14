package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class HoldReplyFaultTest {
    @Test fun theHostReadsEveryReplyWhileTheFaultIsUnset() {
        assertFalse(holdsReply(""))
        assertFalse(holdsReply("0"))
        assertFalse(holdsReply("yes"))
    }

    @Test fun onlyTheExactSwitchHoldsAReply() {
        assertTrue(holdsReply("1"))
    }
}
