package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class LegacyPreflightTest {
    private fun needed(jsonAhead: Boolean = false, reconciled: Boolean = false, backup: Boolean = false, rows: Boolean = true) =
        LegacyRnStoreGuard.preflightNeeded(jsonAhead, reconciled, backup, rows)

    @Test fun theJsonAheadMarkerAlwaysNeedsIt() {
        assertTrue(needed(jsonAhead = true))
        assertTrue(needed(jsonAhead = true, reconciled = true, backup = true))

        assertTrue(needed(jsonAhead = true, reconciled = true))
    }

    @Test fun aBackupTheImportStillReadsNeedsIt() {
        assertTrue(needed(backup = true))
        assertTrue(needed(backup = true, reconciled = true, rows = false))
    }

    @Test fun aFinishedImportOrNoBackupOpensAtOnce() {
        assertFalse(needed(backup = true, reconciled = true))
        assertFalse(needed())
        assertFalse(needed(rows = false))
        assertFalse(needed(reconciled = true))
    }
}
