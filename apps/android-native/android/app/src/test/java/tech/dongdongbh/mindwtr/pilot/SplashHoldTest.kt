package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test

class SplashHoldTest {
    @Test
    fun aFastStartWaitsOnlyForTheRestOfTheMinimum() {
        assertEquals(500, splashHoldMs(shownForMs = 0, openedFromLauncher = true))
        assertEquals(180, splashHoldMs(shownForMs = 320, openedFromLauncher = true))
    }

    @Test
    fun aSlowStartNeverWaits() {
        assertEquals(0, splashHoldMs(shownForMs = 500, openedFromLauncher = true))
        assertEquals(0, splashHoldMs(shownForMs = 9_000, openedFromLauncher = true))
    }

    @Test
    fun aLinkAShareOrAShortcutNeverWaits() {
        assertEquals(0, splashHoldMs(shownForMs = 0, openedFromLauncher = false))
    }
}
