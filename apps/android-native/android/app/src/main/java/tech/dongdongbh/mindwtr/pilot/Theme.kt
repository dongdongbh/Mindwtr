package tech.dongdongbh.mindwtr.pilot

import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.padding
import android.os.Build
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt


@Immutable
data class ThemeColors(
    val bg: Color, val cardBg: Color, val taskItemBg: Color, val text: Color, val secondaryText: Color, val icon: Color,
    val border: Color, val tint: Color, val onTint: Color, val tabIconDefault: Color, val tabIconSelected: Color,
    val inputBg: Color, val danger: Color, val success: Color, val warning: Color, val filterBg: Color,
)


private fun rgb(hex: String): Color {
    require(hex.length == 7 && hex[0] == '#') { "Unsupported color $hex" }
    return Color(0xFF000000 or hex.substring(1).toLong(16))
}

private fun rgba(red: Int, green: Int, blue: Int, alpha: Float) = Color(red, green, blue, (alpha * 255).roundToInt())


private fun palette(vararg hex: String): ThemeColors = hex.map(::rgb).let { c ->
    ThemeColors(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[9], c[10], c[11], c[12], c[13], c[14], c[15])
}

private val LIGHT = palette("#F6F7FB", "#FFFFFF", "#F1F5F9", "#0F172A", "#4B5563", "#4B5563", "#E2E8F0", "#2563EB",
    "#FFFFFF", "#4B5563", "#2563EB", "#EEF2F7", "#EF4444", "#10B981", "#F59E0B", "#EEF2F7")
private val DARK = palette("#151718", "#1F2937", "#1F2937", "#ECEDEE", "#9CA3AF", "#9BA1A6", "#374151", "#60A5FA",
    "#0F172A", "#9BA1A6", "#60A5FA", "#374151", "#EF4444", "#10B981", "#F59E0B", "#374151")

private val M3_LIGHT = palette("#F9FAFF", "#EEF1F7", "#E5E9F0", "#1A1C1E", "#43474F", "#43474F", "#73777F", "#1B6EF3",
    "#FFFFFF", "#43474F", "#1B6EF3", "#DFE3EB", "#BA1A1A", "#0F7B3D", "#8C5A00", "#DFE3EB")
private val M3_DARK = palette("#111318", "#1B1E24", "#22252B", "#E3E2E6", "#C3C6CF", "#C3C6CF", "#8D9199", "#AAC7FF",
    "#003063", "#C3C6CF", "#AAC7FF", "#43474E", "#FFB4AB", "#7CDC94", "#F2C16E", "#43474E")

private val PRESETS = mapOf(
    "eink" to palette("#FFFFFF", "#FFFFFF", "#FFFFFF", "#000000", "#000000", "#000000", "#000000", "#000000",
        "#FFFFFF", "#000000", "#000000", "#FFFFFF", "#000000", "#000000", "#000000", "#FFFFFF"),
    "nord" to palette("#2E3440", "#3B4252", "#3B4252", "#ECEFF4", "#D8DEE9", "#D8DEE9", "#4C566A", "#88C0D0",
        "#2E3440", "#D8DEE9", "#88C0D0", "#434C5E", "#BF616A", "#A3BE8C", "#EBCB8B", "#434C5E"),
    "catppuccin-macchiato" to palette("#24273A", "#363A4F", "#363A4F", "#CAD3F5", "#A5ADCB", "#A5ADCB", "#5B6078", "#C6A0F6",
        "#24273A", "#A5ADCB", "#C6A0F6", "#494D64", "#ED8796", "#A6DA95", "#EED49F", "#494D64"),
    "dracula" to palette("#282A36", "#343746", "#343746", "#F8F8F2", "#ADB5CB", "#ADB5CB", "#44475A", "#BD93F9",
        "#282A36", "#ADB5CB", "#BD93F9", "#424450", "#FF5555", "#50FA7B", "#FFB86C", "#424450"),
    "gruvbox-light" to palette("#F2E5BC", "#FBF1C7", "#FBF1C7", "#3C3836", "#665C54", "#7C6F64", "#D5C4A1", "#076678",
        "#FBF1C7", "#7C6F64", "#076678", "#EBDBB2", "#9D0006", "#79740E", "#AD3903", "#EBDBB2"),
    "gruvbox-dark" to palette("#282828", "#32302F", "#32302F", "#EBDBB2", "#BDAE93", "#A89984", "#504945", "#9EB9AE",
        "#282828", "#A89984", "#9EB9AE", "#3C3836", "#FB4934", "#B8BB26", "#FABD2F", "#3C3836"),
    "sepia" to palette("#F4ECD8", "#FAF3E3", "#FAF3E3", "#3B2F2F", "#7A5C3E", "#7A5C3E", "#E2D3B5", "#956735",
        "#FFF6E7", "#7A5C3E", "#956735", "#F0E3C8", "#B44B3B", "#5F7D4A", "#B5813C", "#EFE2C7"),
    "oled" to palette("#000000", "#000000", "#000000", "#E5E7EB", "#9CA3AF", "#9CA3AF", "#374151", "#4F9DFF",
        "#000000", "#6B7280", "#4F9DFF", "#0B0B0B", "#F87171", "#34D399", "#FBBF24", "#0B0B0B"),
)


object ThemeChoice {
    class Reply(val mode: String, val preset: String, val material: Boolean, val scheme: String?,
                val statusLight: Map<String, StatusColors>, val statusDark: Map<String, StatusColors>, val priority: Map<String, Color>)


    var current by mutableStateOf<Reply?>(null)
        private set

    private fun palette(json: JSONObject): Map<String, StatusColors> = json.keys().asSequence().associateWith { status ->
        json.getJSONObject(status).let { StatusColors(coreColor(it.getString("bg")), coreColor(it.getString("text")), coreColor(it.getString("border"))) }
    }

    fun load(json: JSONObject) {
        val status = json.getJSONObject("status")
        val priority = json.getJSONObject("priority")
        current = Reply(
            json.getString("mode"), json.getString("preset"), json.getBoolean("material"), if (json.isNull("scheme")) null else json.getString("scheme"),
            palette(status.getJSONObject("light")), palette(status.getJSONObject("dark")),
            priority.keys().asSequence().associateWith { rgb(priority.getString(it)) },
        )
    }
}


@Immutable
data class StatusColors(val bg: Color, val text: Color, val border: Color)


fun coreColorOrNull(hex: String?): Color? {
    val digits = hex?.takeIf { it.startsWith("#") }?.substring(1) ?: return null
    if (digits.any { it.digitToIntOrNull(16) == null }) return null
    return when (digits.length) {
        3 -> Color(0xFF000000 or digits.map { "$it$it" }.joinToString("").toLong(16))
        6 -> Color(0xFF000000 or digits.toLong(16))
        8 -> Color((digits.substring(6).toLong(16) shl 24) or digits.substring(0, 6).toLong(16))
        else -> null
    }
}

private fun coreColor(hex: String): Color = requireNotNull(coreColorOrNull(hex)) { "Unsupported color $hex" }


private const val THUMB_IMAGE = 250f / 255f


@Immutable
class RnSwitchProps(val trackOff: Color, val trackOn: Color, val thumbOff: Color? = null, val thumbOn: Color? = null)


@Immutable
class MindwtrTheme(val colors: ThemeColors, val isDark: Boolean, val isMaterial: Boolean, private val statuses: Map<String, StatusColors>, private val priorities: Map<String, Color>,
                   val isEink: Boolean = false, focusTintAlpha: Float = 0.10f, val preset: String? = null, val wallpaper: ColorScheme? = null) {

    private val isNamedPreset = preset != null && preset != "default"

    private val accentFollowsTheme = isNamedPreset || wallpaper != null

    fun identityColorOrNull(hex: String?): Color? = coreColorOrNull(hex)?.let(::einkSafe)

    fun einkSafe(color: Color): Color = if (isEink) Color.Black else color

    fun status(value: String): StatusColors = statuses[value] ?: StatusColors(colors.filterBg, colors.secondaryText, colors.border)

    fun priority(value: String?): Color? = value?.let(priorities::get)

    val rowRadius = if (isMaterial) 16.dp else 14.dp
    val captureRadius = if (isMaterial) 16.dp else 10.dp

    val star = colors.warning
    val attention = colors.warning

    val context = when (preset) {
        "eink" -> ICON_MASK
        "catppuccin-macchiato" -> rgb("#8AADF4")
        "nord" -> rgb("#88C0D0")
        "dracula" -> rgb("#8BE9FD")
        "gruvbox-dark" -> rgb("#83A598")
        "gruvbox-light" -> rgb("#076678")
        "sepia" -> rgb("#2E8CB8")
        "oled" -> rgb("#60A5FA")
        else -> rgb("#3B82F6")
    }
    val tag = when (preset) {
        "eink" -> ICON_MASK
        "catppuccin-macchiato" -> rgb("#C6A0F6")
        "nord" -> rgb("#B48EAD")
        "dracula" -> rgb("#BD93F9")
        "gruvbox-dark" -> rgb("#D3869B")
        "gruvbox-light" -> rgb("#8F3F71")
        "sepia" -> rgb("#8C5EBA")
        "oled" -> rgb("#A78BFA")
        else -> rgb("#7C3AED")
    }
    val metaAmber = colors.warning

    val projectWaiting = if (isNamedPreset) status("waiting").text else rgb("#F59E0B")
    val projectSomeday = if (isNamedPreset) status("someday").text else rgb("#A855F7")

    val onAction = rgb("#FFFFFF")

    fun onActionSurface(fill: Color): Color =
        if (!isEink && isDark && contrastRatio(colors.onTint, fill) > contrastRatio(onAction, fill)) colors.onTint else onAction

    val transparent = rgba(0, 0, 0, 0f)

    val scrim = rgba(0, 0, 0, 0.35f)

    val menuScrim = rgba(0, 0, 0, 0.5f)

    val pickerScrim = rgba(0, 0, 0, 0.45f)

    val divider = rgba(148, 163, 184, 0.2f)


    val filledBg = wallpaper?.primaryContainer ?: if (!isMaterial) colors.tint else if (isDark) rgb("#00458B") else rgb("#D7E2FF")
    val filledText = wallpaper?.onPrimaryContainer ?: if (!isMaterial) colors.onTint else if (isDark) rgb("#D7E2FF") else rgb("#001B3E")

    val processWash = colors.tint.copy(alpha = 0x29 / 255f)

    val starWash = star.copy(alpha = 0x22 / 255f)
    val dangerWash = colors.danger.copy(alpha = 0x1A / 255f)
    val tintTrack = colors.tint.copy(alpha = 0x55 / 255f)


    val settingsSwitch = RnSwitchProps(rgb("#767577"), if (wallpaper != null) colors.tint else rgb("#3B82F6"))

    val generalSwitch = RnSwitchProps(colors.secondaryText, colors.tint)

    val captureSwitch = RnSwitchProps(colors.border, tintTrack, colors.border, colors.tint)

    val referenceSwitch = RnSwitchProps(colors.border, colors.tint)


    fun switchThumb(on: Boolean, enabled: Boolean, systemDark: Boolean): Color = when {
        !enabled -> if (systemDark) rgb("#616161") else rgb("#BDBDBD")
        on -> if (systemDark) rgb("#80CBC4") else rgb("#008577")
        else -> if (systemDark) rgb("#BDBDBD") else rgb("#F1F1F1")
    }


    fun switchThumbShade(color: Color): Color =
        Color(red = color.red * THUMB_IMAGE, green = color.green * THUMB_IMAGE, blue = color.blue * THUMB_IMAGE, alpha = color.alpha)

    val focusRowBg = if (isEink) colors.taskItemBg else colors.tint.copy(alpha = focusTintAlpha).compositeOver(colors.taskItemBg)
    val focusRowBorderWidth = if (isEink) 2.dp else 1.dp

    val availableBg = if (isEink) colors.taskItemBg else if (accentFollowsTheme) wash(colors.tint, 0.05f, 0.08f) else if (isDark) rgba(59, 130, 246, 0.08f) else rgba(59, 130, 246, 0.05f)
    val availableBorder = if (isEink) colors.border else if (accentFollowsTheme) wash(colors.tint, 0.24f, 0.34f) else if (isDark) rgba(59, 130, 246, 0.34f) else rgba(59, 130, 246, 0.24f)

    val sheetScrim = rgba(0, 0, 0, 0.36f)
    val overflowScrim = rgba(0, 0, 0, 0.28f)

    val tintWash = colors.tint.copy(alpha = 0x20 / 255f)

    val waitingStat = if (isNamedPreset) status("waiting").text else rgb("#F59E0B")
    val somedayStat = if (isNamedPreset) status("someday").text else rgb("#8B5CF6")
    val gray = if (isNamedPreset) colors.secondaryText else rgb("#6B7280")

    val restoreAction = if (accentFollowsTheme) colors.tint else rgb("#3B82F6")
    val deleteAction = colors.danger

    val trashRestore = if (isNamedPreset) colors.success else rgb("#22C55E")

    val chipBadge = if (isDark) rgba(255, 255, 255, 0.12f) else rgba(0, 0, 0, 0.08f)

    val reviewProgress = if (accentFollowsTheme) colors.tint else rgb("#3B82F6")
    val railCurrent = colors.tint.copy(alpha = 0x1A / 255f)
    val railDone = colors.success.copy(alpha = 0x1A / 255f)
    val railDoneBorder = colors.success.copy(alpha = 0x66 / 255f)

    val promptScrim = rgba(0, 0, 0, 0.5f)

    fun tone(value: String?): Color? = when (value) { "success" -> colors.success; "warning" -> colors.warning; "danger" -> colors.danger; else -> null }

    fun wash(color: Color, light: Float, dark: Float): Color = color.copy(alpha = if (isDark) dark else light)


    val manageButton = if (accentFollowsTheme) colors.tint else rgb("#2563EB")
    val swatchBorder = if (isDark) colors.border else rgba(15, 23, 42, 0.15f)
    val swatchSelected = colors.text
    val settingsScrim = rgba(0, 0, 0, 0.4f)

    val settingsLink = if (accentFollowsTheme) colors.tint else rgb("#3B82F6")

    val exportAction = if (accentFollowsTheme) colors.tint else rgb("#3B82F6")

    val feedbackScrim = rgba(0, 0, 0, 0.42f)

    val analyticsSwitch = RnSwitchProps(rgb("#767577"), rgb("#71717A"), rgb("#F4F4F5"), rgb("#F4F4F5"))

    val feedbackSwitch = RnSwitchProps(colors.border, colors.tint.copy(alpha = 0x66 / 255f), colors.secondaryText, colors.tint)
    val settingsCheck = if (accentFollowsTheme) colors.tint else rgb("#3B82F6")

    val captureSave = if (wallpaper != null) colors.tint else rgb("#3B82F6")
    val nowLine = colors.danger
    val blockFill = if (isDark) colors.tint.copy(alpha = 0.85f) else colors.tint
    val blockText = onActionSurface(blockFill.compositeOver(colors.bg))
    val blockTime = if (isDark) blockText else blockText.copy(alpha = 0.9f)
    val composerScrim = rgba(0, 0, 0, 0.55f)

    val alertScrim = rgba(0, 0, 0, 0.58f)

    val announcementScrim = rgba(0, 0, 0, 0.42f)

    val onboardingScrim = rgba(2, 6, 23, 0.68f)

    fun calendarTone(value: String?, source: Color? = null): Color? = when (value) {
        "tint" -> colors.tint; "danger" -> colors.danger; "secondary" -> colors.secondaryText; "text" -> colors.text; "input" -> colors.inputBg
        "source" -> source ?: colors.secondaryText; else -> null
    }

    fun columnTone(value: String): Color = when (value) {
        "tint" -> colors.tint; "warning" -> colors.warning; "secondaryText" -> colors.secondaryText; "success" -> colors.success; else -> colors.text
    }
}


fun Modifier.fade(alpha: Float): Modifier = graphicsLayer { this.alpha = alpha }


internal val ICON_MASK = rgb("#000000")

internal fun contrastRatio(a: Color, b: Color): Float {
    val first = a.luminance() + 0.05f
    val second = b.luminance() + 0.05f
    return maxOf(first, second) / minOf(first, second)
}


fun wallpaperColorsApply(reply: ThemeChoice.Reply?, sdk: Int): Boolean =
    reply?.material == true && PRESETS[reply.preset] == null && sdk >= Build.VERSION_CODES.S

private fun Color.labDistance(other: Color): Float {
    val a = convert(ColorSpaces.CieLab)
    val b = other.convert(ColorSpaces.CieLab)
    return sqrt((a.red - b.red).pow(2) + (a.green - b.green).pow(2) + (a.blue - b.blue).pow(2))
}

private fun Color.awayFrom(accent: Color, alternate: String): Color = if (labDistance(accent) < 25f) rgb(alternate) else this

private fun wallpaperPalette(scheme: ColorScheme, dark: Boolean): ThemeColors {
    val fixed = if (dark) M3_DARK else M3_LIGHT
    val accent = scheme.primary
    return ThemeColors(scheme.surface, scheme.surfaceContainer, scheme.surfaceContainerHigh, scheme.onSurface, scheme.onSurfaceVariant,
        scheme.onSurfaceVariant, scheme.outline, accent, scheme.onPrimary, scheme.onSurfaceVariant, accent, scheme.surfaceVariant,
        fixed.danger.awayFrom(accent, if (dark) "#FF7461" else "#93000A"),
        (if (dark) fixed.success else rgb("#0B6E36")).awayFrom(accent, if (dark) "#4ADE80" else "#067906"),
        fixed.warning.awayFrom(accent, if (dark) "#FF9F43" else "#A04100"), scheme.surfaceVariant)
}

fun mindwtrTheme(reply: ThemeChoice.Reply?, systemDark: Boolean, wallpaper: ((dark: Boolean) -> ColorScheme)? = null): MindwtrTheme {
    val dark = reply?.scheme?.let { it == "dark" } ?: systemDark
    val material = reply?.material == true
    val preset = if (reply?.mode == "system-oled" && dark) "oled" else reply?.preset
    val wallpaperScheme = wallpaper?.takeIf { material && PRESETS[preset] == null }?.invoke(dark)
    val colors = PRESETS[preset] ?: when {
        wallpaperScheme != null -> wallpaperPalette(wallpaperScheme, dark)
        material -> if (dark) M3_DARK else M3_LIGHT
        else -> if (dark) DARK else LIGHT
    }
    val statuses = reply?.let { if (dark) it.statusDark else it.statusLight }.orEmpty()
    val priorities = if (reply?.mode == "system-oled" && dark) {
        mapOf("urgent" to rgb("#F87171"), "high" to rgb("#FB923C"), "medium" to rgb("#FBBF24"), "low" to rgb("#60A5FA"))
    } else {
        reply?.priority.orEmpty()
    }
    return MindwtrTheme(colors, dark, material, statuses, priorities, preset == "eink", focusTintAlpha(preset, dark), preset, wallpaperScheme)
}

private fun focusTintAlpha(preset: String?, dark: Boolean): Float = when {
    preset == "catppuccin-macchiato" -> 0.06f
    dark -> 0.12f
    else -> 0.10f
}

val LocalTheme = staticCompositionLocalOf { mindwtrTheme(null, false) }


@Composable
fun MindwtrTheme(reply: ThemeChoice.Reply?, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val wallpaper = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && wallpaperColorsApply(reply, Build.VERSION.SDK_INT)) { dark: Boolean ->
        if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
    } else null
    val theme = mindwtrTheme(reply, isSystemInDarkTheme(), wallpaper)
    val c = theme.colors
    val base = theme.wallpaper ?: if (theme.isDark) darkColorScheme() else lightColorScheme()
    val scheme = base.copy(
        primary = c.tint, onPrimary = c.onTint, primaryContainer = c.filterBg, onPrimaryContainer = c.text,
        secondaryContainer = c.filterBg, onSecondaryContainer = c.text,
        background = c.bg, onBackground = c.text, surface = c.cardBg, onSurface = c.text,
        surfaceVariant = c.inputBg, onSurfaceVariant = c.secondaryText, outline = c.border, outlineVariant = c.border,
        error = c.danger, surfaceContainerLowest = c.cardBg, surfaceContainerLow = c.cardBg, surfaceContainer = c.cardBg,
        surfaceContainerHigh = c.cardBg, surfaceContainerHighest = c.inputBg,
    )
    CompositionLocalProvider(LocalTheme provides theme) { MaterialTheme(colorScheme = scheme, content = content) }
}


fun Modifier.rnBorder(width: Dp, color: Color, shape: Shape): Modifier = border(width, color, shape).padding(width)

fun selectedOptionBorder(selected: Boolean): Dp = if (selected) 2.dp else 1.dp


@Composable
fun Modifier.focusHoverHighlight(source: InteractionSource, shape: Shape): Modifier {
    val focused by source.collectIsFocusedAsState()
    val hovered by source.collectIsHoveredAsState()
    val theme = LocalTheme.current
    return drawWithContent {
        if (hovered) drawOutline(shape.createOutline(size, layoutDirection, this), theme.tintWash)
        drawContent()
        if (focused) {
            val ring = 2.dp.toPx()
            inset(ring / 2) { drawOutline(shape.createOutline(size, layoutDirection, this), theme.colors.tint, style = Stroke(ring)) }
        }
    }
}


fun Modifier.rnBorderBottom(color: Color): Modifier = drawBehind {
    drawRect(color, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx()))
}.padding(bottom = 1.dp)


fun Modifier.rnBorderTop(color: Color): Modifier = drawBehind {
    drawRect(color, Offset.Zero, Size(size.width, 1.dp.toPx()))
}.padding(top = 1.dp)


const val COMPACT_TEXT_MAX_SCALE = 1.2f


internal fun Density.grownWithText(size: Dp, text: TextUnit): Dp = size * (text.toDp().value / text.value).coerceAtLeast(1f)

fun compactFontFactor(fontScale: Float, maxScale: Float = COMPACT_TEXT_MAX_SCALE): Float = if (fontScale <= maxScale) 1f else maxScale / fontScale


@Composable
fun TextStyle.compact(): TextStyle = compact(LocalDensity.current)

fun TextStyle.compact(density: Density): TextStyle {
    val factor = compactFontFactor(density.fontScale)
    val size = if (factor == 1f) fontSize else fontSize * factor
    val line = if (lineHeight.isSp) with(density) { (lineHeight.toDp().value / size.toDp().value).em } else lineHeight

    return copy(fontSize = size, lineHeight = line, lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None))
}


fun rnText(size: Int, weight: Int, lineHeight: Int? = null, letterSpacing: Float = 0f) = TextStyle(
    fontFamily = FontFamily.Default, fontSize = size.sp, fontWeight = FontWeight(weight),
    lineHeight = lineHeight?.sp ?: TextUnit.Unspecified, letterSpacing = letterSpacing.sp,

    lineHeightStyle = if (lineHeight == null) null else LineHeightStyle(LineHeightStyle.Alignment.Proportional, LineHeightStyle.Trim.None),
    platformStyle = if (lineHeight == null) PlatformTextStyle(includeFontPadding = true) else null,
)
