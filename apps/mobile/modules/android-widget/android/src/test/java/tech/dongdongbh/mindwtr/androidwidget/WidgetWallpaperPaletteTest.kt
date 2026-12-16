package tech.dongdongbh.mindwtr.androidwidget

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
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
    assertEquals(0xFFD97706.toInt(), palette.warning)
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
  }

  @Test
  fun otherThemesKeepThePayloadPalette() {
    assertEquals(0xFF2563EB.toInt(), payload("light").resolvedPalette(context)!!.accent)
  }
}
