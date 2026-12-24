package tech.dongdongbh.mindwtr.pilot

import android.app.Activity
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.LayoutDirection
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.map
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min


const val EXPANDED_NAV_MIN_WIDTH = 600f
const val EXPANDED_NAV_MIN_USABLE_HEIGHT = 480f
const val SIDEBAR_MIN_WIDTH = 1100f
const val SIDEBAR_WIDTH = 240f
const val TWO_PANE_MIN_CONTENT_WIDTH = 640f
const val PANE_MAX_TEXT_SCALE = 1.35f
const val LIST_PANE_SHARE = 0.4f
const val LIST_PANE_MIN_WIDTH = 320f
const val LIST_PANE_MAX_WIDTH = 400f
const val FOLD_HALF_MIN_WIDTH = 240f
const val TASK_PANE_WIDTH = 400f
const val WIDE_SCREEN_MIN_WIDTH = 480f
const val ADAPTIVE_HINGE_ACTION_GAP = 8f
const val COMPACT_ACTION_PANE_MIN_HEIGHT = 260f
const val FLOW_MAX_WIDTH = 640f
const val TASK_TEXT_MAX_WIDTH = 600f
const val DIALOG_MAX_WIDTH = 560f
const val BUTTON_MAX_WIDTH = 480f
const val DIALOG_SIDE_GAP = 8f
const val DIALOG_END_GAP = 12f

data class WindowFrame(val x: Float, val y: Float, val width: Float, val height: Float)

data class WindowEdges(val top: Float = 0f, val right: Float = 0f, val bottom: Float = 0f, val left: Float = 0f)

data class FoldFeature(val left: Float, val top: Float, val right: Float, val bottom: Float, val vertical: Boolean,
                       val separating: Boolean, val fullOcclusion: Boolean) {
    val active: Boolean get() = separating || fullOcclusion
}

enum class NavigationKind { TabBar, Rail, Sidebar }

enum class PaneContent { List, Wide, Board, Flow }

data class PaneFrames(val content: WindowFrame?, val task: WindowFrame?)

data class WindowSnapshot(val width: Float, val height: Float, val features: List<FoldFeature>)

data class AdaptiveWindow(
    val width: Float,
    val height: Float,
    val fontScale: Float,
    val insets: WindowEdges,
    val usableWidth: Float,
    val usableHeight: Float,
    val navigation: NavigationKind,
    val railOnRight: Boolean,
    val navigationWidth: Float,
    val navigationFrame: WindowFrame,
    val navigationActionFrame: WindowFrame,
    val activeFeature: FoldFeature?,
    val foregroundFrame: WindowFrame,
    val contentFrame: WindowFrame,
    val listAndDetail: Pair<WindowFrame, WindowFrame>?,
    val sidebarFits: Boolean,
    val crossedFold: FoldFeature?,
) {
    val isExpanded: Boolean get() = navigation != NavigationKind.TabBar
    val framed: Boolean get() = isExpanded || activeFeature != null
    val folded: Boolean get() = activeFeature?.vertical == true

    fun panes(content: PaneContent, taskOpen: Boolean): PaneFrames {
        val single = if (folded) foldHalf(contentFrame, activeFeature!!) else contentFrame
        val covered = if (taskOpen) PaneFrames(null, single) else null
        return when (content) {
            PaneContent.List -> listAndDetail?.let { PaneFrames(it.first, it.second) } ?: covered ?: PaneFrames(single, null)
            PaneContent.Flow -> covered ?: PaneFrames(if (isExpanded) single.centered(FLOW_MAX_WIDTH) else single, null)
            PaneContent.Wide, PaneContent.Board -> when {
                content == PaneContent.Board && !taskOpen && isExpanded -> PaneFrames(contentFrame, null)
                folded -> panes(PaneContent.List, taskOpen)
                !taskOpen -> PaneFrames(contentFrame, null)
                !isExpanded || contentFrame.width - TASK_PANE_WIDTH < WIDE_SCREEN_MIN_WIDTH -> covered!!
                else -> contentFrame.split(contentFrame.width - TASK_PANE_WIDTH, railOnRight).let { PaneFrames(it.first, it.second) }
            }
        }
    }

    fun contentDialogs(pane: WindowFrame): WindowFrame = if (activeFeature != null) (if (folded) foldHalf(pane, activeFeature) else pane)
        else WindowFrame(0f, 0f, width, height)

    fun acrossFold(pane: WindowFrame): WindowEdges = if (activeFeature != null) insideFrame(pane, contentDialogs(pane)) else WindowEdges()

    fun dialogPlace(pane: WindowFrame): DialogPlace? {
        if (!framed) return null
        val area = if (crossedFold == null) pane else pane.copy(y = foregroundFrame.y, height = foregroundFrame.height)
        val card = area.centered(min(DIALOG_MAX_WIDTH, area.width - 2 * DIALOG_SIDE_GAP))
        val top = max(area.y, insets.top) + DIALOG_END_GAP
        val bottom = min(area.y + area.height, height - insets.bottom) - DIALOG_END_GAP
        return DialogPlace(width, height, card.copy(y = top, height = max(0f, bottom - top)))
    }
}

data class DialogPlace(val windowWidth: Float, val windowHeight: Float, val card: WindowFrame) {
    val edges: WindowEdges get() = insideFrame(WindowFrame(0f, 0f, windowWidth, windowHeight), card)
}

fun foldShift(top: Float, height: Float, fold: FoldFeature): Float {
    val highestBottom = fold.top - ADAPTIVE_HINGE_ACTION_GAP
    return if (top + height > highestBottom && top < fold.bottom + ADAPTIVE_HINGE_ACTION_GAP) highestBottom - height - top else 0f
}

fun menuTop(anchorTop: Float, anchorBottom: Float, height: Float, above: WindowFrame, below: WindowFrame): Float {
    fun fits(top: Float) = listOf(above, below).any { top >= it.y && top + height <= it.y + it.height }
    val half = if ((anchorTop + anchorBottom) / 2 < below.y) above else below
    return listOf(anchorBottom, anchorTop - height).firstOrNull(::fits) ?: anchorBottom.coerceIn(half.y, max(half.y, half.y + half.height - height))
}

fun dayPanelHalf(areaTop: Float, areaBottom: Float, keyboardUp: Boolean, above: WindowFrame, below: WindowFrame): Pair<Float, Float> =
    if (keyboardUp) max(areaTop, above.y) to above.y + above.height else below.y to min(areaBottom, below.y + below.height)

data class MoreSheetFrame(val bottom: Float, val left: Float, val maxHeight: Float, val width: Float, val top: Float? = null)


private fun WindowFrame.centered(max: Float): WindowFrame = if (width <= max) this else copy(x = x + (width - max) / 2, width = max)

private fun WindowFrame.split(startWidth: Float, rtl: Boolean): Pair<WindowFrame, WindowFrame> {
    val endWidth = width - startWidth
    return if (rtl) copy(x = x + endWidth, width = startWidth) to copy(width = endWidth)
    else copy(width = startWidth) to copy(x = x + startWidth, width = endWidth)
}

private fun foldSides(frame: WindowFrame, fold: FoldFeature): Pair<WindowFrame, WindowFrame> {
    val right = frame.x + frame.width
    val foldLeft = fold.left.coerceIn(frame.x, right)
    val foldRight = fold.right.coerceIn(foldLeft, right)
    return frame.copy(width = foldLeft - frame.x) to frame.copy(x = foldRight, width = right - foldRight)
}

private fun foldHalf(frame: WindowFrame, fold: FoldFeature): WindowFrame =
    foldSides(frame, fold).let { (left, right) -> if (left.width > right.width) left else right }

private fun listAndDetail(content: WindowFrame, scale: Float, fold: FoldFeature?, rtl: Boolean): Pair<WindowFrame, WindowFrame>? = when {
    fold == null -> content.takeIf { it.width >= TWO_PANE_MIN_CONTENT_WIDTH * min(scale, PANE_MAX_TEXT_SCALE) }
        ?.let { it.split((it.width * LIST_PANE_SHARE).coerceIn(LIST_PANE_MIN_WIDTH, LIST_PANE_MAX_WIDTH), rtl) }
    !fold.vertical -> null
    else -> foldSides(content, fold).let { (left, right) -> if (rtl) right to left else left to right }
        .takeIf { (list, detail) -> min(list.width, detail.width) >= FOLD_HALF_MIN_WIDTH }
}

private fun intersectionArea(feature: FoldFeature, width: Float, height: Float): Float {
    val left = max(0f, min(width, feature.left))
    val right = max(left, min(width, feature.right))
    val top = max(0f, min(height, feature.top))
    val bottom = max(top, min(height, feature.bottom))
    return if (feature.vertical) max(1f, right - left) * max(0f, bottom - top) else max(0f, right - left) * max(1f, bottom - top)
}

private fun intersectsWindow(feature: FoldFeature, width: Float, height: Float): Boolean =
    if (feature.vertical) feature.left <= width && feature.right >= 0 && feature.top < height && feature.bottom > 0
    else feature.top <= height && feature.bottom >= 0 && feature.left < width && feature.right > 0

fun activeFoldFeature(snapshot: WindowSnapshot?, width: Float, height: Float): FoldFeature? =
    snapshot?.features?.filter { it.active && intersectsWindow(it, width, height) }?.maxByOrNull { intersectionArea(it, width, height) }

private fun splitAroundFeature(frame: WindowFrame, feature: FoldFeature, railOnRight: Boolean): WindowFrame {
    val frameRight = frame.x + frame.width
    val frameBottom = frame.y + frame.height
    if (feature.vertical) {
        val featureLeft = max(frame.x, min(frameRight, feature.left))
        val featureRight = max(featureLeft, min(frameRight, feature.right))
        val leftFrame = WindowFrame(frame.x, frame.y, max(0f, featureLeft - ADAPTIVE_HINGE_ACTION_GAP - frame.x), frame.height)
        val rightX = min(frameRight, featureRight + ADAPTIVE_HINGE_ACTION_GAP)
        val rightFrame = WindowFrame(rightX, frame.y, max(0f, frameRight - rightX), frame.height)
        if (leftFrame.width == rightFrame.width) return if (!railOnRight) rightFrame else leftFrame
        return if (leftFrame.width > rightFrame.width) leftFrame else rightFrame
    }
    val featureTop = max(frame.y, min(frameBottom, feature.top))
    val featureBottom = max(featureTop, min(frameBottom, feature.bottom))
    val topFrame = WindowFrame(frame.x, frame.y, frame.width, max(0f, featureTop - ADAPTIVE_HINGE_ACTION_GAP - frame.y))
    val bottomY = min(frameBottom, featureBottom + ADAPTIVE_HINGE_ACTION_GAP)
    val bottomFrame = WindowFrame(frame.x, bottomY, frame.width, max(0f, frameBottom - bottomY))
    return if (topFrame.height >= bottomFrame.height) topFrame else bottomFrame
}

private fun actionFrame(frame: WindowFrame, feature: FoldFeature, railOnRight: Boolean, expanded: Boolean): WindowFrame {
    val frameRight = frame.x + frame.width
    val frameBottom = frame.y + frame.height
    if (feature.vertical) {
        if (!expanded) return splitAroundFeature(frame, feature, railOnRight)
        val featureLeft = max(frame.x, min(frameRight, feature.left))
        val featureRight = max(featureLeft, min(frameRight, feature.right))
        if (!railOnRight) return WindowFrame(frame.x, frame.y, max(0f, featureLeft - ADAPTIVE_HINGE_ACTION_GAP - frame.x), frame.height)
        val rightX = min(frameRight, featureRight + ADAPTIVE_HINGE_ACTION_GAP)
        return WindowFrame(rightX, frame.y, max(0f, frameRight - rightX), frame.height)
    }
    if (expanded) return splitAroundFeature(frame, feature, railOnRight)
    val featureBottom = max(frame.y, min(frameBottom, feature.bottom))
    val bottomY = min(frameBottom, featureBottom + ADAPTIVE_HINGE_ACTION_GAP)
    val bottomFrame = WindowFrame(frame.x, bottomY, frame.width, max(0f, frameBottom - bottomY))
    return if (bottomFrame.height >= COMPACT_ACTION_PANE_MIN_HEIGHT) bottomFrame else splitAroundFeature(frame, feature, railOnRight)
}

private fun Float.positive(fallback: Float) = if (isFinite() && this > 0f) this else fallback

private fun Float.nonNegative() = if (isFinite()) max(0f, this) else 0f

fun resolveAdaptiveWindow(width: Float, height: Float, fontScale: Float = 1f, insets: WindowEdges = WindowEdges(), rtl: Boolean = false,
                          snapshot: WindowSnapshot? = null, sidebarHidden: Boolean = false): AdaptiveWindow {
    val w = width.positive(390f)
    val h = height.positive(844f)
    val scale = max(1f, fontScale.positive(1f))
    val edges = WindowEdges(insets.top.nonNegative(), insets.right.nonNegative(), insets.bottom.nonNegative(), insets.left.nonNegative())
    val usableWidth = max(0f, w - edges.left - edges.right)
    val baseUsableHeight = max(0f, h - edges.top - edges.bottom)
    val matches = snapshot != null && run {
        val widthMatches = abs(snapshot.width - w) <= 48f
        val orientationMatches = (snapshot.width >= snapshot.height) == (w >= h)
        widthMatches && (orientationMatches || h < snapshot.height - 48f)
    }
    val feature = activeFoldFeature(snapshot.takeIf { matches }, w, h)
    val safe = WindowFrame(edges.left, edges.top, usableWidth, baseUsableHeight)
    val aboveFold = feature?.let { safe.copy(height = it.top - ADAPTIVE_HINGE_ACTION_GAP - safe.y) } ?: safe
    val crossedFold = feature?.takeIf {
        !it.vertical && w < EXPANDED_NAV_MIN_WIDTH && aboveFold.height >= COMPACT_ACTION_PANE_MIN_HEIGHT &&
            safe.y + safe.height - it.bottom - ADAPTIVE_HINGE_ACTION_GAP >= COMPACT_ACTION_PANE_MIN_HEIGHT
    }
    val foreground = if (crossedFold != null) aboveFold else feature?.let { splitAroundFeature(safe, it, rtl) } ?: safe
    val navigationFrame = if (feature != null && !feature.vertical) foreground else safe
    val usableHeight = navigationFrame.height
    val expanded = w >= EXPANDED_NAV_MIN_WIDTH && usableHeight >= EXPANDED_NAV_MIN_USABLE_HEIGHT
    val horizontalFold = feature?.takeIf { !it.vertical && crossedFold == null }
    val pane = if (horizontalFold == null) WindowFrame(edges.left, 0f, usableWidth, h)
        else if (foreground.y > horizontalFold.top) WindowFrame(edges.left, foreground.y, usableWidth, max(0f, h - foreground.y))
        else WindowFrame(edges.left, 0f, usableWidth, foreground.y + foreground.height)
    fun beside(width: Float) = pane.split(width, rtl).second
    val sidebarContent = beside(SIDEBAR_WIDTH)
    val sidebarFits = expanded && w >= SIDEBAR_MIN_WIDTH && sidebarContent.width >= TWO_PANE_MIN_CONTENT_WIDTH * min(scale, PANE_MAX_TEXT_SCALE) &&
        (feature?.vertical != true || listAndDetail(sidebarContent, scale, feature, rtl) != null)
    val navigation = when {
        !expanded -> NavigationKind.TabBar
        sidebarFits && !sidebarHidden -> NavigationKind.Sidebar
        else -> NavigationKind.Rail
    }
    val navigationWidth = if (navigation == NavigationKind.Sidebar) SIDEBAR_WIDTH else if (scale > 1.15f) 104f else 88f
    val content = if (expanded) beside(navigationWidth) else pane
    return AdaptiveWindow(w, h, scale, edges, usableWidth, usableHeight, navigation, rtl, navigationWidth, navigationFrame,
        feature?.let { actionFrame(safe, it, rtl, expanded) } ?: safe, feature, foreground, content,
        if (expanded) listAndDetail(content, scale, feature, rtl) else null, sidebarFits, crossedFold)
}

fun insideFrame(bounds: WindowFrame, frame: WindowFrame) = WindowEdges(
    top = max(0f, frame.y - bounds.y),
    right = max(0f, bounds.x + bounds.width - frame.x - frame.width),
    bottom = max(0f, bounds.y + bounds.height - frame.y - frame.height),
    left = max(0f, frame.x - bounds.x),
)

fun moreSheetFrame(layout: AdaptiveWindow, tabBarHeight: Float, railItemsAtTop: Boolean = false): MoreSheetFrame? {
    if (!layout.isExpanded && layout.activeFeature == null) return null
    val frame = layout.navigationActionFrame
    val overlayBottom = max(0f, layout.height - if (layout.isExpanded) 0f else tabBarHeight)
    val frameBottom = min(overlayBottom, frame.y + frame.height)
    val availableTop = min(frameBottom, frame.y + 12f)
    val availableBottom = max(availableTop, frameBottom - 12f)
    val width = max(0f, min(420f, frame.width - 24f))
    val minLeft = frame.x + 12f
    val maxLeft = max(minLeft, frame.x + frame.width - width - 12f)
    val triggerOnRight = if (layout.isExpanded) layout.railOnRight else !layout.railOnRight
    val preferredLeft = if (!triggerOnRight) frame.x + layout.navigationWidth + 12f else frame.x + frame.width - layout.navigationWidth - width - 12f
    return MoreSheetFrame(max(12f, overlayBottom - availableBottom), max(minLeft, min(maxLeft, preferredLeft)), max(0f, availableBottom - availableTop), width,
        availableTop.takeIf { railItemsAtTop && layout.isExpanded })
}


val LocalMoreSheetFrame = compositionLocalOf<MoreSheetFrame?> { null }

val LocalPaneFrame = compositionLocalOf<WindowFrame?> { null }

val LocalAcrossFold = compositionLocalOf { WindowEdges() }

val LocalCrossedWindow = compositionLocalOf<AdaptiveWindow?> { null }

val LocalPaneToasts = compositionLocalOf { true }

val LocalDialogPlace = compositionLocalOf<DialogPlace?> { null }


private fun Activity.foldFeatures(density: Float): Flow<List<FoldFeature>> = WindowInfoTracker.getOrCreate(this).windowLayoutInfo(this).map { info ->
    info.displayFeatures.filterIsInstance<FoldingFeature>().map { feature ->
        val bounds = feature.bounds
        FoldFeature(bounds.left / density, bounds.top / density, bounds.right / density, bounds.bottom / density,
            feature.orientation != FoldingFeature.Orientation.HORIZONTAL, feature.isSeparating, feature.occlusionType == FoldingFeature.OcclusionType.FULL)
    }
}


@Composable
fun rememberAdaptiveWindow(sidebarHidden: Boolean = false): AdaptiveWindow {
    val density = LocalDensity.current
    val activity = LocalContext.current as? Activity
    val features = remember(activity, density.density) { activity?.foldFeatures(density.density) ?: emptyFlow() }.collectAsState(emptyList()).value
    val size = LocalWindowInfo.current.containerSize
    val width = size.width / density.density
    val height = size.height / density.density
    val bars = WindowInsets.systemBars.union(WindowInsets.displayCutout)
    val direction = LocalLayoutDirection.current
    val insets = WindowEdges(bars.getTop(density) / density.density, bars.getRight(density, direction) / density.density,
        bars.getBottom(density) / density.density, bars.getLeft(density, direction) / density.density)
    return resolveAdaptiveWindow(width, height, density.fontScale, insets, direction == LayoutDirection.Rtl, WindowSnapshot(width, height, features), sidebarHidden)
}
