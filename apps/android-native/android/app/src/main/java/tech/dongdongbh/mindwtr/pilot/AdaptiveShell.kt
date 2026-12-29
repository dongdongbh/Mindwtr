package tech.dongdongbh.mindwtr.pilot

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import org.json.JSONObject


internal fun paneContent(processing: Boolean, searching: Boolean, listed: MenuScreen?, tab: Screen, quickView: String): PaneContent = when {
    processing -> PaneContent.Flow
    searching -> PaneContent.List
    listed == MenuScreen.Weekly || listed == MenuScreen.Daily || listed == MenuScreen.MindSweep -> PaneContent.Flow
    listed == MenuScreen.Board -> PaneContent.Board
    listed == MenuScreen.Calendar || listed == MenuScreen.Settings -> PaneContent.Wide
    listed == null && tab == Screen.Projects && quickView == "calendar" -> PaneContent.Wide
    else -> PaneContent.List
}


internal fun Modifier.within(frame: WindowFrame, window: AdaptiveWindow): Modifier {
    val pads = insideFrame(WindowFrame(0f, 0f, window.width, window.height), frame)
        .let { PaddingValues.Absolute(it.left.dp, it.top.dp, it.right.dp, it.bottom.dp) }
    return fillMaxSize().padding(pads).consumeWindowInsets(pads)
}


@Composable
private fun Pane(window: AdaptiveWindow, frame: WindowFrame, dialogs: WindowFrame, toasts: Boolean, content: @Composable BoxScope.() -> Unit) {
    val open = remember { mutableIntStateOf(0) }
    CompositionLocalProvider(LocalPaneFrame provides frame.takeIf { window.framed }, LocalAcrossFold provides window.acrossFold(frame), LocalDialogPlace provides window.dialogPlace(dialogs), LocalOpenScrims provides open,
        LocalCrossedWindow provides window.takeIf { it.crossedFold != null }, LocalPaneToasts provides toasts) {
        Box(Modifier.zIndex(if (open.intValue > 0) 1f else 0f).then(if (window.framed) Modifier.within(frame, window).semantics { isTraversalGroup = true } else Modifier.fillMaxSize()), content = content)
    }
}


@Composable
fun AdaptiveShell(model: InboxViewModel, window: AdaptiveWindow, panes: PaneFrames) = with(model) {
    val c = LocalTheme.current.colors
    val open = editor
    val flow = processing?.takeIf { it.onScreen }
    val searching = search
    val listed = menu.screen
    val beside = panes.content != null && open != null
    val popup = capture?.takeIf { window.isExpanded || (open == null && flow == null && searching == null) }
    val railSheet = menu.sheet && window.navigation == NavigationKind.Rail
    val paneToasts = popup == null && !railSheet
    SideEffect { placeTaskBeside(beside); menu.sidebarShown = window.navigation == NavigationKind.Sidebar }

    val screens = rememberSaveableStateHolder()
    val shown = if (flow != null) "processing" else if (searching != null) "search" else listed?.name ?: "tabs"
    var kept by rememberSaveable { mutableStateOf(arrayListOf(shown)) }
    val keeps = screensToKeep(shown, listed, menu.personFrom, processing?.visiting == true)
    LaunchedEffect(keeps) {
        kept.filterNot(keeps::contains).forEach(screens::removeState)
        kept = ArrayList(keeps)
    }

    Box(Modifier.fillMaxSize().background(c.bg)) {
        if (window.isExpanded) NavigationPane(model, window)
        panes.content?.let { frame -> key("content") {
            Pane(window, frame, window.contentDialogs(frame), paneToasts) {
                screens.SaveableStateProvider(shown) {
                    if (flow != null) ProcessInboxScreen(model, flow)
                    else if (searching != null) SearchScreen(model, searching)
                    else if (listed != null) MenuScreenHost(model, listed)
                    else TabScreens(model, window)
                }
            }
        } }
        panes.task?.let { frame -> key("task") {
            Pane(window, frame, frame, paneToasts) {
                if (open != null) {
                    key(open.id) { KeepsFieldFocus { TaskEditorScreen(model, open) } }
                    if (!beside) ToastCard(model, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding().padding(bottom = 16.dp))
                } else TaskPlaceholder()
                if (panes.content != null && !window.folded) Box(Modifier.align(Alignment.CenterStart).fillMaxHeight().width(1.dp).background(c.border))
            }
        } }
        val area = window.contentDialogs(panes.content ?: panes.task ?: window.contentFrame)
        CompositionLocalProvider(LocalDialogPlace provides window.dialogPlace(area)) {
            if (railSheet) {
                CompositionLocalProvider(LocalMoreSheetFrame provides moreSheetFrame(window, 0f, rememberRailPlacement().itemsAtTop)) { MoreSheet(model) }
                if (popup == null) (panes.content ?: panes.task)?.let { frame ->
                    Pane(window, frame, frame, toasts = true) {
                        ToastCard(model, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = toastBottomAboveNavigationBar()))
                    }
                }
            }
            popup?.let { draft ->
                Box(Modifier.fillMaxSize().navigationBarsPadding().semantics { testTagsAsResourceId = true }) { CapturePopup(model, draft) }
            }
        }
    }
}


@Composable
fun CapturePane(window: AdaptiveWindow, content: @Composable () -> Unit) {
    val place = window.dialogPlace(window.contentDialogs(window.panes(PaneContent.List, false).content ?: window.contentFrame))
    CompositionLocalProvider(LocalDialogPlace provides place) {
        Box(Modifier.fillMaxSize().background(LocalTheme.current.colors.bg)) {
            Box(if (place == null) Modifier.fillMaxSize() else Modifier.within(place.card.copy(y = 0f, height = window.height).takeIf { window.activeFeature?.vertical != false }
                ?: place.card, window)) { content() }
        }
    }
}


@Composable
private fun TaskPlaceholder() {
    val c = LocalTheme.current.colors
    Column(Modifier.fillMaxSize().background(c.bg).padding(24.dp).testTag("task-placeholder"), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center) {
        Icon(Lucide.ListTodo, null, tint = c.secondaryText, modifier = Modifier.size(32.dp).fade(0.6f))
        Text(t("calendar.chooseTask"), style = rnText(15, 500), color = c.secondaryText, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 12.dp))
    }
}


private fun Modifier.navigationEdge(color: Color) = drawBehind {
    drawRect(color, Offset(if (layoutDirection == LayoutDirection.Ltr) size.width - 1f else 0f, 0f), Size(1f, size.height))
}


@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun BoxScope.NavigationPane(model: InboxViewModel, window: AdaptiveWindow) {
    val c = LocalTheme.current.colors
    val frame = window.navigationFrame
    val side = if (window.railOnRight) AbsoluteAlignment.TopRight else AbsoluteAlignment.TopLeft
    val inset = if (window.railOnRight) window.insets.right else window.insets.left
    Box(Modifier.align(side).fillMaxHeight().width((window.navigationWidth + inset).dp).background(c.cardBg).navigationEdge(c.border))
    Box(Modifier.align(side).absolutePadding(left = if (window.railOnRight) 0.dp else inset.dp, right = if (window.railOnRight) inset.dp else 0.dp, top = frame.y.dp)
        .width(window.navigationWidth.dp).height(frame.height.dp).semantics { testTagsAsResourceId = true; isTraversalGroup = true; traversalIndex = 1f }) {
        if (window.navigation == NavigationKind.Sidebar) Sidebar(model) else TabRail(model, window)
    }
}


@Composable
private fun SidebarToggle(model: InboxViewModel, modifier: Modifier = Modifier) {
    val c = LocalTheme.current.colors
    val label = t("keybindings.toggleSidebar")
    val press = remember { MutableInteractionSource() }
    Box(modifier.size(48.dp).clip(CircleShape).focusHoverHighlight(press, CircleShape).clickable(press, null, role = Role.Button) { model.menu.toggleSidebar() }
        .semantics { contentDescription = label }.testTag("sidebar-toggle"), contentAlignment = Alignment.Center) {
        Icon(Lucide.PanelLeft, null, tint = c.secondaryText, modifier = Modifier.size(22.dp))
    }
}


@Composable
private fun BoxScope.TabRail(model: InboxViewModel, window: AdaptiveWindow) {
    val placement = rememberRailPlacement()
    LaunchedEffect(placement) { logRailPlacement(model, placement) }
    if (window.sidebarFits) SidebarToggle(model, Modifier.align(Alignment.TopCenter).padding(top = 4.dp))
    Column(Modifier.fillMaxSize().padding(start = 8.dp, end = 8.dp, bottom = 16.dp)
        .padding(top = if (window.sidebarFits) 56.dp else if (placement.itemsAtTop) 8.dp else 0.dp)
        .testTag("tab-rail"), verticalArrangement = if (placement.itemsAtTop) Arrangement.Top else Arrangement.Bottom) {
        RailSlot(2.dp) { TabItem(model, Screen.Focus, Lucide.Target) }
        RailSlot(2.dp) { TabItem(model, Screen.Inbox, Lucide.Inbox) }
        RailSlot(6.dp) { CaptureButton(model) }
        RailSlot(2.dp) { TabItem(model, Screen.Projects, quickIcon(model.menu.quickView), model.menu.quickLabel) }
        RailSlot(2.dp) { MenuTab(model) }
    }
}


private fun openTileId(screen: MenuScreen?, savedSearch: String): String? = when (screen) {
    null, MenuScreen.MindSweep, MenuScreen.WidgetList -> null
    MenuScreen.Weekly, MenuScreen.Daily -> "review"
    MenuScreen.SavedSearch -> savedSearch
    else -> screen.name.lowercase()
}


@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Sidebar(model: InboxViewModel) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    LaunchedEffect(Unit) { menu.closeSheet(); menu.readMore() }
    val covered = search != null || processing?.onScreen == true
    val tile = if (covered) null else openTileId(menu.screen, menu.savedSearchId)
    val tab = screen.takeIf { !covered && menu.screen == null }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 8.dp, end = 9.dp, bottom = 16.dp).testTag("tab-sidebar"),
        verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val shape = RoundedCornerShape(12.dp)
        val press = remember { MutableInteractionSource() }
        Row(Modifier.padding(top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.weight(1f).heightIn(min = 48.dp).clip(shape).background(c.tint).focusHoverHighlight(press, shape)
                .combinedClickable(press, null, role = Role.Button, onLongClick = { openCapture(AutoRecord.OPPOSITE) }) { openCapture(AutoRecord.DEFAULT) }
                .padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Icon(Lucide.Plus, null, tint = c.onTint, modifier = Modifier.size(20.dp))
                Text(t(if (voice.defaultAudio) "quickAdd.audioCaptureLabel" else "nav.addTask"), style = rnText(14, 700), color = c.onTint, maxLines = 2)
            }
            SidebarToggle(model)
        }
        SidebarItem(t(Screen.Focus.label), Lucide.Target, tab == Screen.Focus) { goTo(Screen.Focus) }
        SidebarItem(t(Screen.Inbox.label), Lucide.Inbox, tab == Screen.Inbox) { goTo(Screen.Inbox) }
        SidebarItem(t(menu.quickLabel), quickIcon(menu.quickView), tab == Screen.Projects) { goTo(Screen.Projects) }
        val more = menu.more ?: return@Column
        for (item in more.view.menuObjects("primary")) SidebarTile(model, item, tile)
        val searches = more.collection("savedSearches")
        if (searches.isNotEmpty()) {
            Text(more.view.getString("savedSearchesTitle").uppercase(), style = rnText(12, 800), color = c.secondaryText,
                modifier = Modifier.padding(start = 12.dp, top = 14.dp, bottom = 4.dp).semantics { heading() })
            for (item in searches) SidebarTile(model, item, tile)
            if (searches.size < more.collectionTotal("savedSearches")) MoreChip(menu.idle) { menu.loadCollection("savedSearches") }
        }
        Box(Modifier.padding(vertical = 10.dp).fillMaxWidth().height(1.dp).background(c.border))
        for (item in more.view.menuObjects("utilities")) SidebarTile(model, item, tile)
    }
}


@Composable
private fun SidebarTile(model: InboxViewModel, item: JSONObject, shown: String?) {
    val theme = LocalTheme.current
    val id = item.getString("id")
    val dot = coreColorOrNull(model.syncBadge.color).takeIf { id == "settings" }
    SidebarItem(item.getString("label"), item.icon() ?: Lucide.Circle, shown == id, model.menu.opens(id),
        theme.identityColorOrNull(item.getString("iconColor")), dot) { if (model.menu.idle) model.menu.openTile(id) }
}


@Composable
private fun SidebarItem(label: String, icon: ImageVector, selected: Boolean, enabled: Boolean = true, color: Color? = null, dot: Color? = null, onClick: () -> Unit) {
    val theme = LocalTheme.current
    val c = theme.colors
    val shape = RoundedCornerShape(10.dp)
    val press = remember { MutableInteractionSource() }
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(shape).then(if (selected) Modifier.background(theme.tintWash) else Modifier).focusHoverHighlight(press, shape)
        .selectable(selected, press, null, enabled = enabled, role = Role.Tab, onClick = onClick).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(icon, null, tint = if (selected) c.tint else color ?: c.secondaryText, modifier = Modifier.size(20.dp))
        Text(label, style = rnText(14, if (selected) 700 else 500), color = if (selected) c.tint else c.text, maxLines = 2, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f))
        dot?.let { Box(Modifier.size(8.dp).clip(CircleShape).background(it)) }
    }
}
