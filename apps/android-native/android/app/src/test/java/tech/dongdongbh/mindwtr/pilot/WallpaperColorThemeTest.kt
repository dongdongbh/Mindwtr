package tech.dongdongbh.mindwtr.pilot

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class WallpaperColorThemeTest {
    private fun reply(mode: String, preset: String = "default", material: Boolean = false, scheme: String? = null) =
        ThemeChoice.Reply(mode, preset, material, scheme, emptyMap(), emptyMap(), emptyMap())

    private val material3Light = reply("material3-light", material = true, scheme = "light")
    private val material3Dark = reply("material3-dark", material = true, scheme = "dark")

    private val greenLight = lightColorScheme(
        primary = Color(0xFF386A20), onPrimary = Color.White, primaryContainer = Color(0xFFB8F397), onPrimaryContainer = Color(0xFF042100),
        surface = Color(0xFFF8FAF0), onSurface = Color(0xFF1A1C18), onSurfaceVariant = Color(0xFF43483E), outline = Color(0xFF74796D),
        surfaceVariant = Color(0xFFDFE4D7), surfaceContainer = Color(0xFFEDEFE4), surfaceContainerHigh = Color(0xFFE7E9DE),
    )
    private val greenDark = darkColorScheme(
        primary = Color(0xFF9DD67D), onPrimary = Color(0xFF0C3900), primaryContainer = Color(0xFF205107), onPrimaryContainer = Color(0xFFB8F397),
        surface = Color(0xFF11140F), onSurface = Color(0xFFE2E3DA), onSurfaceVariant = Color(0xFFC3C8BB), outline = Color(0xFF8D9286),
        surfaceVariant = Color(0xFF43483E), surfaceContainer = Color(0xFF1E201B), surfaceContainerHigh = Color(0xFF282B25),
    )
    private val wallpaper = { dark: Boolean -> if (dark) greenDark else greenLight }

    private fun contrast(a: Color, b: Color): Float {
        val (high, low) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (high + 0.05f) / (low + 0.05f)
    }

    @Test fun onlyMaterial3ThemesOnAndroid12AndLaterTakeWallpaperColors() {
        assertTrue(wallpaperColorsApply(material3Light, 31))
        assertTrue(wallpaperColorsApply(material3Dark, 36))
        assertFalse(wallpaperColorsApply(material3Light, 30))
        assertFalse(wallpaperColorsApply(material3Dark, 24))
        for (mode in listOf("system", "light", "dark", "system-oled")) assertFalse(mode, wallpaperColorsApply(reply(mode), 36))
        for (preset in listOf("nord", "sepia", "eink", "oled", "dracula", "gruvbox-light", "gruvbox-dark", "catppuccin-macchiato")) {
            assertFalse(preset, wallpaperColorsApply(reply(preset, preset), 36))
        }
        assertFalse(wallpaperColorsApply(null, 36))
    }

    @Test fun material3TakesItsSurfacesAndAccentFromTheWallpaperScheme() {
        for ((reply, scheme, dark) in listOf(Triple(material3Light, greenLight, false), Triple(material3Dark, greenDark, true))) {
            val theme = mindwtrTheme(reply, systemDark = !dark, wallpaper = wallpaper)
            val c = theme.colors
            assertEquals(dark, theme.isDark)
            assertEquals(scheme, theme.wallpaper)
            assertEquals(scheme.surface, c.bg)
            assertEquals(scheme.surfaceContainer, c.cardBg)
            assertEquals(scheme.surfaceContainerHigh, c.taskItemBg)
            assertEquals(scheme.onSurface, c.text)
            assertEquals(scheme.onSurfaceVariant, c.secondaryText)
            assertEquals(scheme.outline, c.border)
            assertEquals(scheme.primary, c.tint)
            assertEquals(scheme.onPrimary, c.onTint)
            assertEquals(scheme.primary, c.tabIconSelected)
            assertEquals(scheme.surfaceVariant, c.inputBg)
            assertEquals(scheme.surfaceVariant, c.filterBg)
            assertEquals(scheme.primaryContainer, theme.filledBg)
            assertEquals(scheme.onPrimaryContainer, theme.filledText)
            for (accent in listOf(theme.manageButton, theme.settingsLink, theme.settingsCheck, theme.exportAction, theme.restoreAction,
                theme.reviewProgress, theme.captureSave, theme.settingsSwitch.trackOn)) assertEquals(scheme.primary, accent)
        }
    }

    @Test fun semanticColorsStayFixedUnderWallpaperColors() {
        for ((reply, dark) in listOf(material3Light to false, material3Dark to true)) {
            val fixed = mindwtrTheme(reply, dark)
            val dynamic = mindwtrTheme(reply, dark, wallpaper = wallpaper)
            assertEquals(fixed.colors.danger, dynamic.colors.danger)
            assertEquals(fixed.colors.success, dynamic.colors.success)
            assertEquals(fixed.colors.warning, dynamic.colors.warning)
            assertEquals(fixed.context, dynamic.context)
            assertEquals(fixed.tag, dynamic.tag)
        }
    }

    @Test fun belowAndroid12AndForOtherThemesTheFixedPaletteStays() {
        for (dark in listOf(false, true)) {
            val m3 = if (dark) material3Dark else material3Light
            assertNull(mindwtrTheme(m3, dark).wallpaper)
            for (other in listOf(reply("light", scheme = "light"), reply("dark", scheme = "dark"), reply("nord", "nord", scheme = "dark"), reply("system-oled"), null)) {
                val plain = mindwtrTheme(other, dark)
                val offered = mindwtrTheme(other, dark, wallpaper = wallpaper)
                assertNull(offered.wallpaper)
                assertEquals(plain.colors, offered.colors)
                assertEquals(plain.manageButton, offered.manageButton)
            }
        }
    }

    @Test fun whiteActionTextSwitchesToTheOnTintColorOnPaleDarkAccents() {
        val dark = mindwtrTheme(material3Dark, true, wallpaper = wallpaper)
        assertEquals(dark.colors.onTint, dark.onActionSurface(dark.manageButton))
        assertTrue(contrast(dark.onActionSurface(dark.manageButton), dark.manageButton) >= 4.5f)
        val light = mindwtrTheme(material3Light, false, wallpaper = wallpaper)
        assertTrue(contrast(light.onActionSurface(light.manageButton), light.manageButton) >= 4.5f)
    }
}
