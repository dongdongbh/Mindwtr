package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class SystemBarsTest {
    private val light = 0xFFF6F7FB.toInt()
    private val dark = 0xFF151718.toInt()

    @Test fun statusIconsFollowTheAppThemeNotTheSystemTheme() {
        assertEquals(SystemBarIcons(darkStatusIcons = true, darkNavigationIcons = true), systemBarIcons(light, dark = false))
        assertEquals(SystemBarIcons(darkStatusIcons = false, darkNavigationIcons = false), systemBarIcons(dark, dark = true))
    }

    @Test fun navigationIconsFollowTheBackgroundsLuminance() {
        assertTrue(systemBarIcons(0xFFFFFFFF.toInt(), dark = true).darkNavigationIcons)
        assertFalse(systemBarIcons(0xFF000000.toInt(), dark = false).darkNavigationIcons)
    }

    @Test fun railedTabListsClearTheNavigationBarWhenNoBottomTabBarIsShown() {
        assertTrue(tabContentNeedsNavigationBarPadding(railed = true, projectOpen = false))
        assertFalse(tabContentNeedsNavigationBarPadding(railed = false, projectOpen = false))
        assertFalse(tabContentNeedsNavigationBarPadding(railed = false, projectOpen = true))
        assertFalse(tabContentNeedsNavigationBarPadding(railed = true, projectOpen = true))
    }
}
