package tech.dongdongbh.mindwtr.pilot

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.gestures.snapping.SnapLayoutInfoProvider
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.zIndex
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.launch
import org.json.JSONObject


private class Layouts {
    val columns = HashMap<String, Rect>()
    val cards = HashMap<String, Pair<Float, Float>>()
    var step = 0f
}

private class Held(val id: String, val status: String, val card: JSONObject, val grab: Offset, val size: IntSize)

@Composable
fun BoardList(model: InboxViewModel) = with(model.menu.board) {
    val shown = page ?: return
    val adaptive = rememberAdaptiveWindow()
    val density = LocalDensity.current.density
    var bounds by remember { mutableStateOf<WindowFrame?>(null) }
    val feature = adaptive.activeFeature
    val book = feature?.vertical == true && boardSideBySide(adaptive.navigationFrame, adaptive.fontScale)
    val pane = if (feature == null || book) adaptive.navigationFrame else adaptive.foregroundFrame
    val hinge = bounds?.takeIf { feature != null && !book }?.let { insideFrame(it, pane) } ?: WindowEdges()
    BackHandler(enabled = sheet != null) { sheet?.let { if (it.has("page")) closePicker() else keepSheet(null) } }
    Box(Modifier.fillMaxSize().testTag("board")) {
        Column(Modifier.fillMaxSize()
            .onGloballyPositioned { val r = it.boundsInWindow(); bounds = WindowFrame(r.left / density, r.top / density, r.width / density, r.height / density) }
            .absolutePadding(hinge.left.dp, hinge.top.dp, hinge.right.dp, hinge.bottom.dp)) {
            FilterBar(model, shown)
            Columns(model, shown, boardSideBySide(pane, adaptive.fontScale), feature?.takeIf { book }?.let { it.left to it.right })
        }
        sheet?.let { BoardFilterSheet(model, shown, it) }
    }
}


@Composable
private fun FilterBar(model: InboxViewModel, shown: BoardPage) = with(model.menu) {
    val c = LocalTheme.current.colors
    val bar = shown.view.getJSONObject("bar")
    val active = bar.getBoolean("active")
    val searching = bar.getBoolean("searchActive")
    Row(Modifier.fillMaxWidth().hairline(c.border, top = false).padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        val placeholder = bar.getString("searchPlaceholder")
        val value = board.typed ?: bar.getString("searchQuery")
        val shape = RoundedCornerShape(8.dp)
        Box(Modifier.weight(1f).widthIn(min = 140.dp)) {
            BasicTextField(value, { board.typeSearch(it) }, singleLine = true, textStyle = rnText(14, 400).copy(color = c.text), cursorBrush = SolidColor(c.tint),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = placeholder }.testTag("board-search"),
                decorationBox = { inner ->
                    Box(Modifier.heightIn(min = 44.dp).clip(shape).background(if (searching) c.filterBg else c.inputBg).rnBorder(1.dp, if (searching) c.tint else c.border, shape)
                        .padding(start = 12.dp, end = if (searching) 44.dp else 12.dp, top = 8.dp, bottom = 8.dp), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(placeholder, style = rnText(14, 400), color = c.secondaryText, maxLines = 1)
                        inner()
                    }
                })
            if (searching) {
                val clear = bar.getString("clearLabel")
                Box(Modifier.align(Alignment.CenterEnd).padding(end = 8.dp).size(28.dp).clip(CircleShape).background(c.cardBg)
                    .clearAndSetSemantics { contentDescription = clear; role = Role.Button; onClick { if (idle) board.clearSearch(); idle } }
                    .clickable(enabled = idle) { board.clearSearch() }, contentAlignment = Alignment.Center) {
                    Icon(Lucide.X, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                }
            }
        }
        if (active) {
            val clear = bar.getString("clearLabel")
            Box(Modifier.heightIn(min = 44.dp).widthIn(min = 44.dp)
                .clearAndSetSemantics { contentDescription = clear; role = Role.Button; onClick { if (idle) board.clearFilters(); idle } }
                .clickable(enabled = idle) { board.clearFilters() }, contentAlignment = Alignment.Center) {
                Text(clear, style = rnText(13, 500), color = c.tint)
            }
        }
        val label = bar.getString("filterLabel")
        Row(Modifier.heightIn(min = 44.dp).clip(CircleShape).background(if (active) c.tint else c.filterBg).rnBorder(1.dp, if (active) c.tint else c.border, CircleShape)
            .clearAndSetSemantics { contentDescription = label; role = Role.Button; onClick { board.keepSheet(JSONObject()); true } }
            .clickable { board.keepSheet(JSONObject()) }.padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(Lucide.Filter, null, tint = if (active) c.onTint else c.secondaryText, modifier = Modifier.size(14.dp))
            Text(label, style = rnText(13, 600), color = if (active) c.onTint else c.text)
        }
    }
}


@Composable
private fun Columns(model: InboxViewModel, shown: BoardPage, wide: Boolean, hinge: Pair<Float, Float>?) = with(model.menu) {
    val density = LocalDensity.current
    val c = LocalTheme.current.colors
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val scope = rememberCoroutineScope()
    val row = rememberSaveable(saver = ScrollState.Saver) { ScrollState(0) }
    val stack = rememberSaveable(saver = ScrollState.Saver) { ScrollState(0) }
    val scroll = if (wide) row else stack
    val layouts = remember { Layouts() }
    var viewport by remember { mutableStateOf(Rect.Zero) }
    var held by remember { mutableStateOf<Held?>(null) }
    val finger = remember { mutableStateOf(Offset.Zero) }
    var edgeX by remember { mutableIntStateOf(0) }
    var edgeY by remember { mutableIntStateOf(0) }
    val columns = shown.view.menuObjects("columns")
    val lists = columns.map { it.getString("status") }.associateWith { key(it) { rememberSaveable(saver = ScrollState.Saver) { ScrollState(0) } } }
    val hover by remember(wide) {
        derivedStateOf {
            held?.takeIf { wide }?.let { lifted ->
                val spans = layouts.columns.map { (status, rect) -> status to (rect.left to rect.right) }
                boardDropColumn(finger.value.x - lifted.grab.x + lifted.size.width / 2f, spans, lifted.status)
            }
        }
    }

    LaunchedEffect(edgeX, edgeY, wide) {
        val step = with(density) { 8.dp.toPx() }
        while (edgeX != 0 || edgeY != 0) {
            if (wide) {
                scroll.scrollBy(edgeX * step)
                hover?.let { lists[it] }?.scrollBy(edgeY * step)
            } else scroll.scrollBy(edgeY * step)
            withFrameNanos { }
        }
    }
    val onDrag = { lifted: Held?, at: Offset ->
        if (lifted == null && held != null && wide) scope.launch { scroll.animateScrollBy(boardSnapOffset(scroll.value.toFloat(), layouts.step, scroll.maxValue.toFloat(), 0f)) }
        held = lifted
        finger.value = at
        val margin = with(density) { 72.dp.toPx() }
        edgeX = if (lifted != null && wide) boardEdge(at.x, viewport.left to viewport.right, margin, rtl) else 0
        edgeY = if (lifted != null) boardEdge(at.y, viewport.top to viewport.bottom, margin) else 0
    }
    BoxWithConstraints(Modifier.fillMaxSize().onGloballyPositioned { viewport = Rect(it.positionInRoot(), it.size.toSize()) }) {
        val split = hinge?.let { (start, end) ->
            val left = start - viewport.left / density.density
            val right = end - viewport.left / density.density
            if (rtl) boardHingeSplit(maxWidth.value, maxWidth.value - right, maxWidth.value - left) else boardHingeSplit(maxWidth.value, left, right)
        }
        val columnWidth = split?.width?.dp ?: boardColumnWidth((maxWidth - 32.dp).value, columns.size).dp
        val gap = split?.gap?.dp ?: BOARD_COLUMN_GAP.dp
        val start = split?.start?.dp ?: 16.dp
        val end = split?.let { max(16.dp, maxWidth - start - columnWidth * 2 - gap) } ?: 16.dp
        val stepPx = with(density) { (columnWidth + gap).toPx() }
        LaunchedEffect(stepPx, wide) {
            val before = layouts.step
            layouts.step = stepPx
            if (!wide) return@LaunchedEffect
            withFrameNanos { }
            val target = if (before > 0f) (scroll.value / before).roundToInt() * stepPx
                else scroll.value + boardSnapOffset(scroll.value.toFloat(), stepPx, scroll.maxValue.toFloat(), 0f)
            scroll.scrollTo(target.coerceAtMost(scroll.maxValue.toFloat()).roundToInt())
        }
        val flingFloor = with(density) { 400.dp.toPx() }
        val snap = remember(scroll, flingFloor) {
            object : SnapLayoutInfoProvider {
                override fun calculateApproachOffset(velocity: Float, decayOffset: Float) = decayOffset
                override fun calculateSnapOffset(velocity: Float) =
                    boardSnapOffset(scroll.value.toFloat(), layouts.step, scroll.maxValue.toFloat(), if (abs(velocity) < flingFloor) 0f else velocity)
            }
        }
        val column: @Composable (JSONObject) -> Unit = { column ->
            val status = column.getString("status")
            BoardColumn(model, shown, column, columns, layouts, wide, columnWidth, lists[status], isSource = held?.status == status,
                target = hover == status && status != held?.status, onDrag = onDrag)
        }
        if (wide) Row(Modifier.fillMaxSize().horizontalScroll(scroll, flingBehavior = rememberSnapFlingBehavior(snap)).padding(start = start, end = end, top = 16.dp, bottom = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(gap)) {
            for (each in columns) key(each.getString("status")) { column(each) }
        } else Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            for (each in columns) key(each.getString("status")) { column(each) }
        }
        held?.takeIf { wide }?.let { lifted ->
            val shape = RoundedCornerShape(8.dp)
            Column(Modifier.align(AbsoluteAlignment.TopLeft).absoluteOffset { IntOffset((finger.value.x - lifted.grab.x - viewport.left).roundToInt(), (finger.value.y - lifted.grab.y - viewport.top).roundToInt()) }
                .width(with(density) { lifted.size.width.toDp() }).zIndex(1000f)
                .graphicsLayer { scaleX = 1.05f; scaleY = 1.05f }
                .shadow(12.dp, shape).clip(shape).background(c.cardBg).background(c.taskItemBg).rnBorder(1.dp, c.border, shape).padding(12.dp)) {
                CardFace(lifted.card)
            }
        }
    }
}


@Composable
private fun BoardColumn(model: InboxViewModel, shown: BoardPage, column: JSONObject, columns: List<JSONObject>, layouts: Layouts, wide: Boolean, width: Dp,
                        list: ScrollState?, isSource: Boolean, target: Boolean, onDrag: (Held?, Offset) -> Unit) = with(model.menu) {
    val theme = LocalTheme.current
    val c = theme.colors
    val status = column.getString("status")
    val tone = theme.columnTone(column.getString("tone"))
    val shape = RoundedCornerShape(12.dp)
    val cards = shown.cards[status].orEmpty()

    Column((if (wide) Modifier.width(width).fillMaxHeight() else Modifier.fillMaxWidth()).zIndex(if (isSource) 500f else 0f).shadow(2.dp, shape, clip = false)
        .background(c.cardBg, shape).then(if (target) Modifier.border(2.dp, tone, shape) else Modifier).heightIn(min = 100.dp)
        .onGloballyPositioned { layouts.columns[status] = Rect(it.positionInRoot(), it.size.toSize()) }) {
        Box(Modifier.fillMaxWidth().height(4.dp).background(tone, RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp)))
        val label = column.getString("label")
        val count = column.getInt("count")
        Row(Modifier.fillMaxWidth().rnBorderBottom(c.border).padding(12.dp).testTag("board-column")
            .clearAndSetSemantics { contentDescription = "$label · $count"; heading() },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, style = rnText(15, 600), color = c.text)
            Text("$count", style = rnText(12, 600), color = c.text, modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(c.filterBg)
                .rnBorder(1.dp, tone, RoundedCornerShape(10.dp)).padding(horizontal = 8.dp, vertical = 2.dp))
        }
        Column((if (wide && list != null) Modifier.weight(1f).verticalScroll(list) else Modifier).fillMaxWidth().heightIn(min = 50.dp).padding(10.dp)) {
            cards.forEachIndexed { index, card ->
                val id = card.getJSONObject("row").getString("id")
                key(id) {
                    BoardCard(model, shown, card, status, cards.getOrNull(index - 1)?.getJSONObject("row")?.getString("id"), cards, columns, layouts, wide, onDrag)
                }
            }
            column.menuText("empty")?.let {
                Text(it, style = rnText(13, 400), color = c.secondaryText, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp))
            }
            if (cards.size < count) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { MoreChip(idle) { board.more(status) } }
        }
    }
}


@Composable
private fun BoardCard(model: InboxViewModel, shown: BoardPage, card: JSONObject, status: String, before: String?, cards: List<JSONObject>,
                      columns: List<JSONObject>, layouts: Layouts, wide: Boolean, onDrag: (Held?, Offset) -> Unit) = with(model.menu) {
    val theme = LocalTheme.current
    val c = theme.colors
    val haptics = LocalHapticFeedback.current
    val row = card.getJSONObject("row")
    val meta = card.getJSONObject("card")
    val id = row.getString("id")

    val revision = row.optString("taskRevision")
    val title = row.getString("title")
    val swipes = shown.view.getJSONObject("cardActions").getJSONObject("swipes")
    val duplicateLabel = swipes.getJSONObject("left").getString("label")
    val deleteLabel = swipes.getJSONObject("right").getString("label")
    val swipe = remember(id) { Animatable(0f) }
    val scope = rememberCoroutineScope()
    var width by remember { mutableFloatStateOf(1f) }
    var left by remember { mutableFloatStateOf(0f) }
    var top by remember { mutableFloatStateOf(0f) }
    var height by remember { mutableFloatStateOf(0f) }

    val press = remember { MutableInteractionSource() }
    var lifted by remember { mutableStateOf<Held?>(null) }
    val held = lifted != null
    var finger by remember { mutableStateOf(Offset.Zero) }
    val grab = lifted?.grab ?: Offset.Zero
    val lift = if (held && !wide) finger.y - grab.y - top else 0f
    val canEdit = model.writable && !model.busy && model.failedAction == null
    val run = { action: String -> if (canEdit) { if (action == "duplicate") board.duplicate(id) else board.trash(id, revision) } }
    val swipeActions = listOf("left" to duplicateLabel, "right" to deleteLabel)
    val drop = {
        val center = finger.y - grab.y + height / 2
        val spans = columns.mapNotNull { column ->
            val status = column.getString("status")
            layouts.columns[status]?.let { status to if (wide) it.left to it.right else it.top to it.bottom }
        }
        val target = boardDropColumn(if (wide) finger.x - grab.x + width / 2 else center, spans, status)
        if (target != status) board.move(id, revision, target, null, sameColumn = false)
        else {
            var after: String? = null
            for (other in cards) {
                val otherId = other.getJSONObject("row").getString("id")
                if (otherId == id) continue
                val (otherTop, otherHeight) = layouts.cards[otherId] ?: continue
                if (center > otherTop + otherHeight / 2) after = otherId
            }
            if (after != before) board.move(id, revision, status, after, sameColumn = true)
        }
    }

    val dropNow by rememberUpdatedState(drop)
    val moveActions = columns.mapNotNull { column ->
        val target = column.getString("status")
        if (target == status) null else CustomAccessibilityAction("${t("bulk.moveTo")}: ${column.getString("label")}") { if (canEdit) board.move(id, revision, target, null, sameColumn = false); canEdit }
    }
    val spoken = listOfNotNull(title, meta.menuText("projectTitle")).plus(meta.optJSONArray("tags").ids()).plus(meta.optJSONArray("contexts").ids())
        .plus(listOfNotNull(meta.menuText("timeEstimateLabel"))).joinToString(", ")
    val shape = RoundedCornerShape(8.dp)
    Box(Modifier.padding(bottom = 8.dp).zIndex(if (held) 1000f else 1f)
        .onGloballyPositioned { coordinates ->
            left = coordinates.positionInRoot().x
            top = coordinates.positionInRoot().y
            height = coordinates.size.height.toFloat()
            layouts.cards[id] = top to height
        }) {
        if (swipe.value > 0f) SwipePanel(duplicateLabel, c.tint, Alignment.CenterStart, Modifier.matchParentSize())
        if (swipe.value < 0f) SwipePanel(deleteLabel, c.danger, Alignment.CenterEnd, Modifier.matchParentSize())
        HoldFor(CARD_HOLD_MS) {
            Column(Modifier.fillMaxWidth().onSizeChanged { width = it.width.toFloat().coerceAtLeast(1f) }
                .testTag("board-card")
                .clearAndSetSemantics {
                    contentDescription = spoken; role = Role.Button

                    if (canEdit) {
                        onClick(t("common.edit")) { model.openEditor(id); true }
                        customActions = swipeActions.map { (side, label) -> CustomAccessibilityAction(label) { run(if (side == "left") "duplicate" else "trash"); true } } + moveActions
                    } else disabled()
                }
                .clickable(press, null, enabled = canEdit) { model.openEditor(id) }
                .pointerInput(id, canEdit, "hold") {
                    if (!canEdit) return@pointerInput
                    detectDragGesturesAfterLongPress(
                        onDragStart = { at ->
                            val picked = Held(id, status, card, at, IntSize(width.roundToInt(), height.roundToInt()))
                            lifted = picked; finger = Offset(left, top) + at
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress); onDrag(picked, finger)
                        },
                        onDragEnd = { dropNow(); lifted = null; onDrag(null, Offset.Zero) },
                        onDragCancel = { lifted = null; onDrag(null, Offset.Zero) },
                    ) { change, _ -> change.consume(); finger = Offset(left, top) + change.position; onDrag(lifted, finger) }
                }
                .draggable(rememberDraggableState { delta -> scope.launch { swipe.snapTo(swipe.value + delta) } }, Orientation.Horizontal, enabled = canEdit && !held && !wide,
                    onDragStopped = {
                        val side = if (swipe.value > width / 2) "left" else if (swipe.value < -width / 2) "right" else null
                        scope.launch { swipe.animateTo(0f) }

                        side?.let { run(if (it == "left") "duplicate" else "trash") }
                    })
                .graphicsLayer { translationX = swipe.value; translationY = lift; if (held && wide) alpha = 0.35f else if (held) { scaleX = 1.05f; scaleY = 1.05f; alpha = 0.85f } }
                .shadow(if (held) 12.dp else 3.dp, shape).clip(shape).background(c.taskItemBg).focusHoverHighlight(press, shape).rnBorder(1.dp, c.border, shape).padding(12.dp)) {
                CardFace(card)
            }
        }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CardFace(card: JSONObject) {
    val c = LocalTheme.current.colors
    val title = card.getJSONObject("row").getString("title")
    val meta = card.getJSONObject("card")
    Text(title, style = rnText(14, 500), color = c.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (meta.optBoolean("showMetaRow")) {
        FlowRow(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            meta.menuText("projectTitle")?.let { project ->
                val color = LocalTheme.current.identityColorOrNull(meta.menuText("projectColor")) ?: c.secondaryText
                Row(Modifier.clip(RoundedCornerShape(10.dp)).background(c.filterBg).rnBorder(1.dp, color, RoundedCornerShape(10.dp))
                    .padding(horizontal = 8.dp, vertical = 1.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(Lucide.Folder, null, tint = c.text, modifier = Modifier.size(12.dp))
                    Text(project, style = rnText(11, 700, 14), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            for (token in meta.optJSONArray("tags").ids() + meta.optJSONArray("contexts").ids()) {
                Text(token, style = rnText(11, 400, 14), color = c.secondaryText, modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(c.filterBg)
                    .rnBorder(1.dp, c.border, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 1.dp))
            }
            meta.menuText("timeEstimateLabel")?.let { estimate ->
                Row(Modifier.clip(RoundedCornerShape(4.dp)).background(c.filterBg).rnBorder(1.dp, c.border, RoundedCornerShape(4.dp))
                    .padding(horizontal = 8.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(Lucide.Clock3, null, tint = c.secondaryText, modifier = Modifier.size(12.dp))
                    Text(estimate, style = rnText(11, 600, 14), color = c.secondaryText)
                }
            }
        }
    }
}


@Composable
private fun SwipePanel(label: String, border: Color, align: Alignment, modifier: Modifier) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(8.dp)
    Box(modifier.clip(shape).background(c.bg).rnBorder(1.dp, border, shape).padding(horizontal = 20.dp), contentAlignment = align) {
        Text(label, style = rnText(14, 600), color = c.text)
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BoardFilterSheet(model: InboxViewModel, shown: BoardPage, open: JSONObject) = with(model.menu) {
    val theme = LocalTheme.current
    val c = theme.colors
    val view = shown.view
    val sheetView = view.getJSONObject("sheet")
    val bar = view.getJSONObject("bar")
    val filters = shown.filters
    val picker = open.menuText("page")
    val all = t("common.all")
    val excluded = t("filters.excluded")
    val close = t("common.close")
    val setSheet = { value: JSONObject? -> board.keepSheet(value) }
    val bottom = max(12.dp, windowNavigationBottom())
    Box(Modifier.fillMaxSize().windowScrim(theme.scrim).clickable(role = Role.Button) { setSheet(null) }.semantics { contentDescription = close }) {
        val shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
        val tall = (LocalConfiguration.current.screenHeightDp * 0.82f).dp
        Column(Modifier.align(Alignment.BottomCenter).windowImePadding().fillMaxWidth().then(if (picker != null) Modifier.height(tall) else Modifier.heightIn(max = tall))
            .clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape).pointerInput(Unit) { detectTapGestures { } }.testTag("board-filters")
            .semantics { contentDescription = t("filters.label") }.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = bottom)) {
            Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                if (picker != null) Text(t("common.back"), style = rnText(13, 600), color = c.tint, modifier = Modifier.heightIn(min = 44.dp)
                    .clickable(role = Role.Button) { board.closePicker() }.padding(end = 8.dp, top = 12.dp, bottom = 12.dp))
                val sheetTitle = t(when (picker) { "tokens" -> "filters.contexts"; "projects" -> "filters.projects"; else -> "filters.label" })
                Text(sheetTitle, style = rnText(16, 700), color = c.text,
                    modifier = Modifier.weight(1f).semantics { heading() })
                if (bar.getBoolean("active")) Text(t("filters.clear"), style = rnText(13, 600), color = c.tint, modifier = Modifier.heightIn(min = 44.dp)
                    .clickable(enabled = idle, role = Role.Button) { board.clearFilters() }.padding(horizontal = 10.dp, vertical = 12.dp))
            }
            if (picker != null) {


                val query = open.optString("query")
                val found = board.found?.takeIf { it.getString("name") == picker && it.getString("query") == query && it.getString("revision") == shown.revision }
                LaunchedEffect(shown.revision, picker) { if (query.isNotBlank()) board.searchPicker(picker, query, board.found?.optJSONArray("items")?.length() ?: 0) }
                Box(Modifier.padding(bottom = 10.dp)) {
                    SheetField(query, t("common.search"), "${t("common.search")} ${t(if (picker == "tokens") "filters.contexts" else "filters.projects")}") { board.pickerQuery(picker, it) }
                }
                val options = if (query.isBlank()) shown.collection(picker) else found?.menuObjects("items").orEmpty()
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    if (options.isEmpty() && (query.isBlank() || found != null)) Text(t("search.noResults"), style = rnText(14, 400), color = c.secondaryText, textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp))
                    for (option in options) {
                        val label = option.optString("title").ifEmpty { option.getString("value") }
                        val out = option.optString("state") == "excluded"
                        val on = option.optString("state") == "included" || option.optBoolean("selected")
                        val pick = { if (picker == "tokens") board.toggleToken(option.getString("value")) else board.toggleProject(option.getString("id")) }
                        Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).hairline(c.border, top = false)
                            .clearAndSetSemantics { contentDescription = if (out) "$label ($excluded)" else label; role = Role.Button; selected = on; onClick { if (idle) pick(); idle } }
                            .clickable(enabled = idle) { pick() }.padding(horizontal = 4.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(label, style = rnText(14, 400, 19).copy(textDecoration = if (out) TextDecoration.LineThrough else null),
                                color = if (out) c.danger else c.text, maxLines = 2, modifier = Modifier.weight(1f))
                            if (on || out) Text(if (out) excluded else t("bulk.selected"), style = rnText(12, 600), color = if (out) c.danger else c.tint)
                        }
                    }
                    if (query.isBlank() && options.size < shown.collectionTotal(picker)) Box(Modifier.padding(vertical = 8.dp)) { MoreChip(idle) { board.more(picker) } }
                    if (found != null && options.size < found.getInt("total")) Box(Modifier.padding(vertical = 8.dp)) { MoreChip(idle) { board.searchPicker(picker, query, options.size + 100) } }
                    if (picker == "tokens") Column(Modifier.padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (sheetView.getBoolean("showContextMatchMode")) MatchMode(model, "context", t("filters.contextMatchMode"), filters.optString("contextMatchMode"))
                        if (sheetView.getBoolean("showTagMatchMode")) MatchMode(model, "tag", t("filters.tagMatchMode"), filters.optString("tagMatchMode"))
                    }
                }
            } else {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    val chips = shown.collection("chips")
                    val extra = sheetView.menuObjects("additionalChips")
                    if (chips.isNotEmpty() || extra.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SheetLabel(t("filters.active"))
                        val active = chips + extra
                        GrowingChipRows(active.size) { index ->
                            val chip = active[index]
                            val label = chip.getString("label")
                            SheetChip(label, true, chip.optBoolean("excluded"), remove = "${t("filters.remove")}: $label", enabled = idle) { board.filterEdit(chip.getJSONObject("edit")) }
                        }
                        if (chips.size < shown.collectionTotal("chips")) MoreChip(idle) { board.more("chips") }
                    }
                    DueSection(model, sheetView.getJSONObject("due"), open)
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        TaskDates(model, filters, open)
                        if (shown.collectionTotal("tokens") > 0) {
                            val picked = filters.optJSONArray("tokens").ids() + filters.optJSONArray("excludedTokens").ids().map { "$excluded: $it" }
                            OverviewRow(t("filters.contexts"), picked.joinToString(", ").ifEmpty { all }, all, null) { setSheet(JSONObject(open.toString()).put("page", "tokens")) }
                        }
                        if (shown.collectionTotal("projects") > 0) {
                            val chosen = shown.collection("projects").mapNotNull { project -> project.getString("title").takeIf { project.optBoolean("selected") } }.joinToString(", ")
                            OverviewRow(t("filters.projects"), chosen.ifEmpty { all }, all, null) { setSheet(JSONObject(open.toString()).put("page", "projects")) }
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.End) {
                Text(t("common.done"), style = rnText(14, 700), color = c.tint, modifier = Modifier.heightIn(min = 44.dp)
                    .clickable(role = Role.Button) { setSheet(null) }.padding(horizontal = 10.dp, vertical = 12.dp))
            }
        }
    }
}


@Composable
private fun TaskDates(model: InboxViewModel, filters: JSONObject, open: JSONObject) = with(model.menu) {
    val anyTime = t("filters.anyTime")
    val chosen = filters.optJSONObject("anyDateRange")?.optString("preset")
    val presets = listOf("overdue" to t("filters.datePreset.overdue"), "today" to t("filters.datePreset.today"), "next_7_days" to t("filters.datePreset.next_7_days"),
        "overdue_next_7_days" to t("filters.datePreset.overdue_next_7_days"), "next_14_days" to t("filters.datePreset.next_14_days"),
        "next_30_days" to t("filters.datePreset.next_30_days"), "upcoming" to t("filters.datePreset.upcoming"))
    val edit = { preset: String? -> JSONObject().put("type", "setAnyDateRange").put("value", preset?.let { JSONObject().put("preset", it) } ?: JSONObject.NULL) }
    val options = listOf(JSONObject().put("label", anyTime).put("selected", !filters.has("anyDateRange")).put("edit", edit(null))) +
        presets.map { (preset, label) -> JSONObject().put("label", label).put("selected", preset == chosen).put("edit", edit(preset)) }
    val expanded = open.optBoolean("dates")
    Column {
        OverviewRow(t("filters.taskDates"), presets.firstOrNull { it.first == chosen }?.second ?: anyTime, t("common.all"), expanded) {
            board.keepSheet(JSONObject(open.toString()).put("dates", !expanded))
        }
        if (expanded) Box(Modifier.padding(start = 4.dp, end = 4.dp, top = 10.dp)) {
            GrowingChipRows(options.size) { index ->
                val option = options[index]
                SheetChip(option.getString("label"), option.getBoolean("selected"), false, enabled = idle) { board.filterEdit(option.getJSONObject("edit")) }
            }
        }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DueSection(model: InboxViewModel, due: JSONObject, open: JSONObject) = with(model.menu) {
    val c = LocalTheme.current.colors
    val expanded = open.optBoolean("due")
    val presets = due.menuObjects("presets")
    val on = presets.any { it.getBoolean("selected") }
    val shape = RoundedCornerShape(12.dp)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val spoken = due.getString("accessibilityLabel")
        val fold = { board.keepSheet(JSONObject(open.toString()).put("due", !expanded)) }
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).clip(shape).background(c.bg).rnBorder(1.dp, c.border, shape)
            .clearAndSetSemantics { contentDescription = spoken; role = Role.Button; onClick { fold(); true } }
            .clickable { fold() }.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(due.getString("label"), style = rnText(15, 500), color = c.text)
                Text(due.getString("summary"), style = rnText(13, 400), color = if (on) c.tint else c.secondaryText)
            }
            Text(if (expanded) "−" else "+", style = rnText(20, 400), color = c.secondaryText, textAlign = TextAlign.Center, modifier = Modifier.widthIn(min = 20.dp))
        }
        if (expanded) GrowingChipRows(presets.size) { index ->
            val preset = presets[index]
            SheetChip(preset.getString("label"), preset.getBoolean("selected"), false, enabled = idle) { board.duePreset(preset.getString("preset")) }
        }
    }
}


@Composable
private fun MatchMode(model: InboxViewModel, kind: String, label: String, mode: String) = with(model.menu) {
    val c = LocalTheme.current.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = rnText(12, 600), color = c.secondaryText)
        Row(Modifier.heightIn(min = 36.dp).clip(RoundedCornerShape(18.dp)).background(c.filterBg).rnBorder(1.dp, c.border, RoundedCornerShape(18.dp)).padding(2.dp)) {
            for ((value, text) in listOf("any" to t("filters.matchAny"), "all" to t("common.all"))) {
                val active = mode == value
                Box(Modifier.widthIn(min = 52.dp).heightIn(min = 30.dp).clip(RoundedCornerShape(15.dp)).background(if (active) c.tint else Color.Transparent)
                    .clearAndSetSemantics { contentDescription = "$label: $text"; role = Role.Button; selected = active; onClick { if (idle && !active) board.matchMode(kind, value); idle } }
                    .clickable(enabled = idle && !active) { board.matchMode(kind, value) }.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                    Text(text, style = rnText(12, 700), color = if (active) c.onTint else c.secondaryText)
                }
            }
        }
    }
}
