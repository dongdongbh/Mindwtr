package tech.dongdongbh.mindwtr.pilot

import android.content.Intent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class EntryReplayTest {
    @Test fun anIntentReopenedFromRecentsIsNotTakenAgain() {
        assertTrue(replayedFromRecents(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY))
        assertTrue(replayedFromRecents(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY or Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
    }

    @Test fun aFreshShareLinkWidgetOrNotificationTapIsTaken() {
        assertFalse(replayedFromRecents(0))
        assertFalse(replayedFromRecents(Intent.FLAG_ACTIVITY_NEW_TASK))
        assertFalse(replayedFromRecents(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }
}
