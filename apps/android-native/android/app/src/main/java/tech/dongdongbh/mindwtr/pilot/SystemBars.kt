package tech.dongdongbh.mindwtr.pilot

import android.graphics.Color
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import kotlin.math.pow


data class SystemBarIcons(val darkStatusIcons: Boolean, val darkNavigationIcons: Boolean)


fun systemBarIcons(bg: Int, dark: Boolean): SystemBarIcons = SystemBarIcons(darkStatusIcons = !dark, darkNavigationIcons = luminance(bg) > 0.5)


private fun luminance(argb: Int): Double {
    fun channel(shift: Int): Double {
        val value = ((argb shr shift) and 0xFF) / 255.0
        return if (value <= 0.03928) value / 12.92 else ((value + 0.055) / 1.055).pow(2.4)
    }
    return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
}

private fun transparentBar(darkIcons: Boolean): SystemBarStyle =
    if (darkIcons) SystemBarStyle.light(Color.TRANSPARENT, Color.BLACK) else SystemBarStyle.dark(Color.TRANSPARENT)

fun ComponentActivity.applySystemBars(bg: Int, dark: Boolean) {
    val icons = systemBarIcons(bg, dark)
    enableEdgeToEdge(transparentBar(icons.darkStatusIcons), transparentBar(icons.darkNavigationIcons))
}
