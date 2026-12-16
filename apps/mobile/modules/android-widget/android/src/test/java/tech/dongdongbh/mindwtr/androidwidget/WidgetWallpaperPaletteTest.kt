package tech.dongdongbh.mindwtr.androidwidget

import android.content.Context
import androidx.core.graphics.ColorUtils
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WidgetWallpaperPaletteTest {
  private val context = ApplicationProvider.getApplicationContext<Context>()

  private fun payload(theme: String) = WidgetPayload.parse(
    """{"themeMode": "$theme", "palette": {"background": "#F8FAFC", "card": "#FFFFFF", "text": "#0F172A", "mutedText": "#475569",
      "accent": "#2563EB", "onAccent": "#FFFFFF", "border": "#CBD5E1", "warning": "#D97706"}}""",
  )!!

  private fun color(id: Int) = context.getColor(id)

  @Test
  fun material3LightWidgetsTakeTheWallpaperTones() {
    val palette = payload("material3-light").resolvedPalette(context)!!
    assertEquals(color(android.R.color.system_neutral1_50), palette.background)
    assertEquals(color(android.R.color.system_neutral1_10), palette.card)
    assertEquals(color(android.R.color.system_neutral1_900), palette.text)
    assertEquals(color(android.R.color.system_neutral2_700), palette.mutedText)
    assertEquals(color(android.R.color.system_accent1_600), palette.accent)
    assertEquals(color(android.R.color.system_accent1_0), palette.onAccent)
    assertEquals(color(android.R.color.system_neutral2_200), palette.border)
    assertEquals(0xFF8C5A00.toInt(), palette.warning)
  }

  @Test
  fun material3DarkWidgetsTakeTheWallpaperTones() {
    val palette = payload("material3-dark").resolvedPalette(context)!!
    assertEquals(color(android.R.color.system_neutral1_900), palette.background)
    assertEquals(color(android.R.color.system_neutral1_800), palette.card)
    assertEquals(color(android.R.color.system_neutral1_100), palette.text)
    assertEquals(color(android.R.color.system_neutral2_200), palette.mutedText)
    assertEquals(color(android.R.color.system_accent1_200), palette.accent)
    assertEquals(color(android.R.color.system_accent1_800), palette.onAccent)
    assertEquals(color(android.R.color.system_neutral2_700), palette.border)
    assertEquals(0xFFF2C16E.toInt(), palette.warning)
  }

  private fun labDistance(a: Int, b: Int): Double {
    val x = DoubleArray(3).also { ColorUtils.colorToLAB(a, it) }
    val y = DoubleArray(3).also { ColorUtils.colorToLAB(b, it) }
    return ColorUtils.distanceEuclidean(x, y)
  }

  @Test
  fun overdueWarningMovesAwayFromAnOrangeOrAmberAccent() {
    assertEquals(0xFFF2C16E.toInt(), wallpaperWarning(0xFFAFC9EB.toInt(), dark = true))
    assertEquals(0xFF8C5A00.toInt(), wallpaperWarning(0xFF3E6188.toInt(), dark = false))
    for ((accent, dark) in listOf(0xFFF2BC8F to true, 0xFFE1C387 to true, 0xFF855426 to false, 0xFF765B1A to false)) {
      val warning = wallpaperWarning(accent.toInt(), dark)
      assertTrue(accent.toString(16), labDistance(warning, accent.toInt()) >= 20.0)
    }
  }

  @Test
  fun otherThemesKeepThePayloadPalette() {
    assertEquals(0xFF2563EB.toInt(), payload("light").resolvedPalette(context)!!.accent)
  }
}
