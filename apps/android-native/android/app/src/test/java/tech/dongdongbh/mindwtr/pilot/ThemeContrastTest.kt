package tech.dongdongbh.mindwtr.pilot

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test


class ThemeContrastTest {
    private fun reply(mode: String, preset: String = "default", material: Boolean = false, scheme: String? = null) =
        ThemeChoice.Reply(mode, preset, material, scheme, emptyMap(), emptyMap(), emptyMap())

    private fun named(preset: String, scheme: String) = preset to mindwtrTheme(reply(preset, preset, scheme = scheme), systemDark = scheme != "dark")

    private val darkThemes = listOf(
        "dark" to mindwtrTheme(reply("dark", scheme = "dark"), systemDark = false),
        "material3-dark" to mindwtrTheme(reply("material3-dark", material = true, scheme = "dark"), systemDark = false),
        "system-oled" to mindwtrTheme(reply("system-oled"), systemDark = true),
        named("oled", "dark"), named("nord", "dark"), named("catppuccin-macchiato", "dark"), named("dracula", "dark"), named("gruvbox-dark", "dark"),
    )
    private val lightThemes = listOf(
        "light" to mindwtrTheme(reply("light", scheme = "light"), systemDark = true),
        "material3-light" to mindwtrTheme(reply("material3-light", material = true, scheme = "light"), systemDark = true),
        named("eink", "light"), named("gruvbox-light", "light"), named("sepia", "light"),
    )

    private fun contrast(a: Color, b: Color): Float {
        val (dark, light) = listOf(a.luminance(), b.luminance()).sorted()
        return (light + 0.05f) / (dark + 0.05f)
    }

    private fun accents(theme: MindwtrTheme) = mapOf("accent" to theme.colors.tint, "danger" to theme.colors.danger, "success" to theme.colors.success,
        "warning" to theme.colors.warning, "manage" to theme.manageButton, "capture save" to theme.captureSave, "restore" to theme.restoreAction)

    @Test fun textOnAnAccentInADarkThemeTakesTheEasierToReadOfWhiteAndTheThemesDarkText() {
        for ((name, theme) in darkThemes) {
            assertTrue(name, theme.isDark)
            for ((accent, fill) in accents(theme)) {
                val best = maxOf(contrast(Color.White, fill), contrast(theme.colors.onTint, fill))
                assertEquals("$name $accent", best, contrast(theme.onActionSurface(fill), fill), 0.001f)
            }
            assertTrue("$name Try again", contrast(theme.onActionSurface(theme.colors.tint), theme.colors.tint) >= 4.5f)
        }
    }

    @Test fun calendarBlocksInADarkThemeHaveReadableTitlesAndTimes() {
        for ((name, theme) in darkThemes) {
            val fill = theme.blockFill.compositeOver(theme.colors.bg)
            assertTrue("$name title ${contrast(theme.blockText, fill)}", contrast(theme.blockText, fill) >= 4.5f)
            val time = theme.blockTime.compositeOver(fill)
            assertTrue("$name time ${contrast(time, fill)}", contrast(time, fill) >= 4.5f)
        }
    }

    @Test fun lightAndEinkThemesKeepWhiteTextOnTheirAccents() {
        for ((name, theme) in lightThemes) {
            assertTrue(name, !theme.isDark)
            for ((accent, fill) in accents(theme)) assertEquals("$name $accent", Color.White, theme.onActionSurface(fill))
            assertEquals(name, theme.colors.tint, theme.blockFill)
            assertEquals(name, Color.White, theme.blockText)
            assertEquals(name, Color.White.copy(alpha = 0.9f), theme.blockTime)
            assertTrue("$name accent", contrast(Color.White, theme.colors.tint) >= 4.5f)
        }
    }
}
