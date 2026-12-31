package tech.dongdongbh.mindwtr.pilot

import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.dp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.draw.clip
import androidx.compose.ui.Alignment
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.DisposableEffect
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.round
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.Surface
import kotlin.math.roundToInt


internal val LocalOpenScrims = compositionLocalOf<MutableIntState?> { null }


@Composable
fun Modifier.paneScrim(color: Color): Modifier = if (LocalDialogPlace.current == null) background(color) else windowScrim(color)


@Composable
fun Modifier.windowScrim(color: Color): Modifier {
    val scrims = LocalOpenScrims.current
    DisposableEffect(scrims) {
        scrims?.let { it.intValue += 1 }
        onDispose { scrims?.let { it.intValue -= 1 } }
    }
    var origin by remember { mutableStateOf(IntOffset.Zero) }
    var window by remember { mutableStateOf(IntSize.Zero) }
    val bars = sideBars(WindowInsets.navigationBars, placed = LocalDialogPlace.current != null)
    return onPlaced { placed ->
        val root = placed.findRootCoordinates()
        origin = root.localPositionOf(placed, Offset.Zero).round()
        window = root.size
    }
        .layout { measurable, constraints ->
            val known = window.width > 0 && window.height > 0
            val size = if (known) window else IntSize(constraints.maxWidth, constraints.maxHeight)
            val shift = if (known) origin else IntOffset.Zero
            val placeable = measurable.measure(Constraints.fixed(size.width, size.height))
            layout(constraints.maxWidth, constraints.maxHeight) { placeable.place(-shift.x, -shift.y) }
        }
        .background(color)
        .padding(bars.asPaddingValues())
        .consumeWindowInsets(bars)
}


internal fun sideBars(navigation: WindowInsets, placed: Boolean): WindowInsets =
    if (placed) WindowInsets(0, 0, 0, 0) else navigation.only(WindowInsetsSides.Horizontal)


@Composable
internal fun Modifier.tapOutside(close: () -> Unit): Modifier {
    val latestClose by rememberUpdatedState(close)
    return pointerInput(Unit) { detectTapGestures { latestClose() } }
}


@Composable
fun Modifier.windowImePadding(): Modifier {
    val ime = WindowInsets.ime.asPaddingValues()
    val edges = LocalDialogPlace.current?.edges ?: return padding(ime)
    return absolutePadding(edges.left.dp, edges.top.dp, edges.right.dp, max(edges.bottom.dp, ime.calculateBottomPadding() + 8.dp))
}


@Composable
fun Modifier.paneImePadding(): Modifier = if (LocalDialogPlace.current == null) imePadding() else windowImePadding()


@Composable
fun Modifier.phoneImePadding(): Modifier = if (LocalDialogPlace.current == null) imePadding() else this


@Composable
fun Modifier.dialogFrame(): Modifier = if (LocalDialogPlace.current == null) this else windowImePadding()


@Composable
fun Modifier.dialogSafePadding(): Modifier = if (LocalDialogPlace.current == null) systemBarsPadding() else dialogFrame()


@Composable
fun Modifier.fullscreenDialog(color: Color): Modifier = if (LocalDialogPlace.current == null) fillMaxSize().background(color).systemBarsPadding().imePadding()
    else fillMaxSize().windowImePadding().clip(RoundedCornerShape(16.dp)).background(color).consumeWindowInsets(WindowInsets.ime)


@Composable
fun Modifier.clearOfFold(): Modifier = LocalAcrossFold.current.let { absolutePadding(left = it.left.dp, right = it.right.dp) }


@Composable
private fun Modifier.clearOfCrossedFold(): Modifier {
    val fold = LocalCrossedWindow.current?.crossedFold ?: return this
    return layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        layout(placeable.width, placeable.height) {
            val top = coordinates?.positionInWindow()?.y ?: 0f
            placeable.place(0, foldShift(top.toDp().value, placeable.height.toDp().value, fold).dp.roundToPx())
        }
    }
}


@Composable
fun Modifier.toastInPane(): Modifier = if (LocalPaneFrame.current == null) this else imePadding().fillMaxWidth().clearOfFold().wrapContentWidth().clearOfCrossedFold()


@Composable
fun Modifier.wideButton(): Modifier =
    if (LocalPaneFrame.current == null && LocalDialogPlace.current == null) fillMaxWidth() else widthIn(max = BUTTON_MAX_WIDTH.dp).fillMaxWidth()


@Composable
fun sheetAlignment(): Alignment = if (LocalDialogPlace.current == null) Alignment.BottomCenter else Alignment.Center


@Composable
fun sheetShape(corner: Dp) = if (LocalDialogPlace.current == null) RoundedCornerShape(topStart = corner, topEnd = corner) else RoundedCornerShape(corner)


fun android.app.Dialog.showWithin(place: DialogPlace?) {
    show()
    if (place == null) return
    val density = context.resources.displayMetrics.density
    window?.let { shown ->
        shown.attributes = shown.attributes.apply {
            gravity = android.view.Gravity.CENTER
            x = ((place.card.x + (place.card.width - place.windowWidth) / 2) * density).toInt()
            y = ((place.card.y + (place.card.height - place.windowHeight) / 2) * density).toInt()
        }
    }
}


private class MenuPosition(private val window: AdaptiveWindow, private val density: Float) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val start = if (layoutDirection == LayoutDirection.Ltr) anchorBounds.left else anchorBounds.right - popupContentSize.width
        val top = menuTop(anchorBounds.top / density, anchorBounds.bottom / density, popupContentSize.height / density, window.foregroundFrame, window.navigationActionFrame)
        return IntOffset(start.coerceIn(0, (windowSize.width - popupContentSize.width).coerceAtLeast(0)), (top * density).roundToInt())
    }
}


@Composable
fun AnchoredMenu(expanded: Boolean, onDismissRequest: () -> Unit, modifier: Modifier = Modifier, containerColor: Color = MenuDefaults.containerColor,
                 content: @Composable ColumnScope.() -> Unit) {
    val window = LocalCrossedWindow.current
        ?: return DropdownMenu(expanded, onDismissRequest, modifier, containerColor = containerColor, content = content)
    if (!expanded) return
    val density = LocalDensity.current.density
    Popup(remember(window, density) { MenuPosition(window, density) }, onDismissRequest, PopupProperties(focusable = true)) {
        Surface(shape = MenuDefaults.shape, color = containerColor, tonalElevation = MenuDefaults.TonalElevation, shadowElevation = MenuDefaults.ShadowElevation) {
            Column(modifier.heightIn(max = minOf(window.foregroundFrame.height, window.navigationActionFrame.height).dp).padding(vertical = 8.dp)
                .width(IntrinsicSize.Max).verticalScroll(rememberScrollState()), content = content)
        }
    }
}


@Composable
fun PlacedDialog(onDismissRequest: () -> Unit, content: @Composable () -> Unit) {
    if (LocalDialogPlace.current == null) MindwtrDialog(onDismissRequest, content = content)
    else MindwtrDialog(onDismissRequest, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { onDismissRequest() } }.windowImePadding(), contentAlignment = Alignment.Center) {
            Box(Modifier.pointerInput(Unit) { detectTapGestures { } }) { content() }
        }
    }
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditorSheet(dismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val theme = LocalTheme.current
    if (LocalDialogPlace.current == null) ModalBottomSheet(onDismissRequest = dismiss, modifier = Modifier.withoutAutofillMenuItem(),
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = theme.colors.cardBg, content = content)
    else {
        BackHandler(onBack = dismiss)
        Box(Modifier.fillMaxSize().windowScrim(theme.scrim).pointerInput(Unit) { detectTapGestures { dismiss() } }.windowImePadding(), contentAlignment = Alignment.Center) {
            Column(Modifier.fillMaxWidth().consumeWindowInsets(WindowInsets.ime).clip(RoundedCornerShape(24.dp)).background(theme.colors.cardBg)
                .pointerInput(Unit) { detectTapGestures { } }.padding(top = 20.dp), content = content)
        }
    }
}


@Composable
fun windowNavigationBottom(): Dp = if (LocalDialogPlace.current != null) 0.dp else WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
