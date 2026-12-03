package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class FocusOnlyFoldTest {
    private fun section(key: String, keepsOpen: Boolean = false) = FocusSection(key, key, 1, emptyList(), keepsOpen = keepsOpen)

    private fun view(vararg sections: FocusSection) = FocusView("r", "Tuesday", sections.toList(), emptyList())

    private val open = FocusViewState(JSONObject(), emptyMap())

    @Test fun focusOnlyKeepsTodayOpenWhileItHoldsOverdueOrDueTodayWork() {
        val folded = open.toggledFocusOnly()
        assertTrue(folded.focusOnly)
        assertTrue(folded.shows("focus", keepsOpen = false))
        assertTrue(folded.shows("schedule", keepsOpen = true))
        assertFalse(folded.shows("schedule", keepsOpen = false))
        assertFalse(folded.shows("next", keepsOpen = false))
        assertFalse(folded.shows("reviewProjects", keepsOpen = false))
    }

    @Test fun aFoldSavedBeforeTheWorkCameDueStillShowsItOnceItIsDue() {
        val savedYesterday = open.toggledFocusOnly()
        val reread = FocusViewState(JSONObject().put("focusOnly", savedYesterday.focusOnly), FOCUS_SECTION_KEYS.associateWith { savedYesterday.isOpen(it) })
        assertTrue(reread.shows("schedule", keepsOpen = true))
        assertFalse(reread.shows("next", keepsOpen = false))
    }

    @Test fun theSecondTapOpensEverySectionAgain() {
        val unfolded = open.toggledFocusOnly().toggledFocusOnly()
        assertFalse(unfolded.focusOnly)
        for (key in FOCUS_SECTION_KEYS) assertTrue(key, unfolded.shows(key, keepsOpen = false))
    }

    @Test fun aHeaderTapClosesTodayEvenWhileFocusOnlyKeepsItOpenAndLeavesTheOtherSectionsAsShown() {
        val folded = open.toggledFocusOnly()
        val view = view(section("focus"), section("schedule", keepsOpen = true), section("reviewDue", keepsOpen = true), section("next"))
        val closed = folded.toggledSection("schedule", view.shown(folded))
        assertFalse(closed.focusOnly)
        assertFalse(closed.shows("schedule", keepsOpen = true))
        assertTrue(closed.shows("reviewDue", keepsOpen = true))
        assertFalse(closed.shows("next", keepsOpen = false))
        assertTrue(closed.shows("focus", keepsOpen = false))
    }

    @Test fun parsesKeepsOpenFromTheCoreRead() {
        val json = JSONObject("""{"version":1,"revision":"r","dateLabel":"Tuesday","reviewProjects":[],"sections":[
            {"key":"focus","title":"Focus","total":0,"rows":[]},
            {"key":"schedule","title":"Today","total":0,"rows":[],"keepsOpen":true},
            {"key":"next","title":"Next","total":0,"rows":[],"keepsOpen":false}]}""")
        assertEquals(listOf(false, true, false), FocusView.parse(json).sections.map { it.keepsOpen })
    }
}
