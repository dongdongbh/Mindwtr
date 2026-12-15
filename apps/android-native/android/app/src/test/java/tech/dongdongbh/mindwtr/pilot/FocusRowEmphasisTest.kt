package tech.dongdongbh.mindwtr.pilot

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test


class FocusRowEmphasisTest {
    private fun reply(mode: String, preset: String, material: Boolean = false, scheme: String? = null) =
        ThemeChoice.Reply(mode, preset, material, scheme, emptyMap(), emptyMap(), emptyMap())

    private val themes = mapOf(
        "light" to mindwtrTheme(reply("light", "default", scheme = "light"), false),
        "dark" to mindwtrTheme(reply("dark", "default", scheme = "dark"), true),
        "material3-light" to mindwtrTheme(reply("material3-light", "default", material = true, scheme = "light"), false),
        "material3-dark" to mindwtrTheme(reply("material3-dark", "default", material = true, scheme = "dark"), true),
        "nord" to mindwtrTheme(reply("nord", "nord", scheme = "dark"), true),
        "sepia" to mindwtrTheme(reply("sepia", "sepia", scheme = "light"), false),
        "oled" to mindwtrTheme(reply("oled", "oled", scheme = "dark"), true),
        "system-oled light" to mindwtrTheme(reply("system-oled", "default"), false),
        "system-oled dark" to mindwtrTheme(reply("system-oled", "default"), true),
        "catppuccin-macchiato" to mindwtrTheme(reply("catppuccin-macchiato", "catppuccin-macchiato", scheme = "dark"), true),
        "dracula" to mindwtrTheme(reply("dracula", "dracula", scheme = "dark"), true),
        "gruvbox-light" to mindwtrTheme(reply("gruvbox-light", "gruvbox-light", scheme = "light"), false),
        "gruvbox-dark" to mindwtrTheme(reply("gruvbox-dark", "gruvbox-dark", scheme = "dark"), true),
        "system light" to mindwtrTheme(null, false),
        "system dark" to mindwtrTheme(null, true),
    )

    private fun contrast(a: Color, b: Color): Float {
        val (high, low) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (high + 0.05f) / (low + 0.05f)
    }

    @Test fun starredRowsGetTheAccentTintAndAOnePointAccentBorderWithReadableTextInEveryTheme() {
        for ((name, theme) in themes) {
            val c = theme.colors
            assertNotEquals(name, c.taskItemBg, theme.focusRowBg)
            assertEquals(name, 1.dp, theme.focusRowBorderWidth)
            assertTrue("$name text ${contrast(c.text, theme.focusRowBg)}", contrast(c.text, theme.focusRowBg) >= 4.5f)
            assertTrue("$name secondary ${contrast(c.secondaryText, theme.focusRowBg)}", contrast(c.secondaryText, theme.focusRowBg) >= 4.5f)
            assertTrue("$name border ${contrast(c.tint, c.taskItemBg)}", contrast(c.tint, c.taskItemBg) >= 3f)
        }
    }

    @Test fun einkDrawsNoTintAndAThickerBlackBorder() {
        val eink = mindwtrTheme(reply("eink", "eink", scheme = "light"), false)
        assertEquals(eink.colors.taskItemBg, eink.focusRowBg)
        assertEquals(2.dp, eink.focusRowBorderWidth)
        assertEquals(Color.Black, eink.colors.tint)
    }

    @Test fun starredRowsDropEmphasisInTodaysFocusSectionAndKeepItInOtherFocusSections() {
        assertFalse(focusRowEmphasized("focus", isFocusedToday = true))
        assertFalse(focusRowEmphasized("focus", isFocusedToday = false))
        for (section in listOf("schedule", "reviewDue", "next", "upcoming")) {
            assertTrue(section, focusRowEmphasized(section, isFocusedToday = true))
            assertFalse(section, focusRowEmphasized(section, isFocusedToday = false))
        }
    }
}
