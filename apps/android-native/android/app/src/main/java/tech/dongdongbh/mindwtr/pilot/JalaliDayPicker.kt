package tech.dongdongbh.mindwtr.pilot

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider

private const val DISABLED_ALPHA = 0.38f
private const val YEAR_COLUMNS = 3
private val TOUCH = 48.dp

@Composable
internal fun JalaliDayPicker(names: JalaliNames, start: String?, days: LongRange, dismiss: () -> Unit, pick: (String) -> Unit) {
    val theme = LocalTheme.current
    val c = theme.colors
    val today = remember { localToday() }
    var chosen by rememberSaveable(start) { mutableStateOf(openingDay(start, today, days)) }
    var shownFirstDay by rememberSaveable(start) { mutableStateOf(JalaliMonth.of(chosen).firstDay) }
    var yearsOpen by rememberSaveable { mutableStateOf(false) }
    val month = JalaliMonth.of(shownFirstDay)
    val show = { target: JalaliMonth -> shownFirstDay = target.firstDay; yearsOpen = false }
    val spokenTitle = names.title(month)

    MindwtrDialog(onDismissRequest = dismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect { window?.setDimAmount(0f) }
        Box(Modifier.fillMaxSize().background(theme.alertScrim).pointerInput(Unit) { detectTapGestures { dismiss() } }.semantics { testTagsAsResourceId = true }
            .dialogSafePadding().padding(8.dp), contentAlignment = Alignment.Center) {
            val shape = RoundedCornerShape(18.dp)
            Column(Modifier.widthIn(max = 376.dp).fillMaxWidth().shadow(14.dp, shape).clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
                .pointerInput(Unit) { detectTapGestures { } }.semantics { paneTitle = spokenTitle }.testTag("jalali-day-picker").padding(horizontal = 4.dp, vertical = 8.dp)) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    MonthBar(names, month, days, yearsOpen, { yearsOpen = !yearsOpen }, show)
                    if (yearsOpen) YearGrid(month, days, show)
                    else MonthDays(names, month, days, today, chosen) { chosen = it }
                }
                PickerButtons(today in days, { chosen = today; show(JalaliMonth.of(today)) }, dismiss) { pick(isoDay(chosen)); dismiss() }
            }
        }
    }
}

@Composable
private fun MonthBar(names: JalaliNames, month: JalaliMonth, days: LongRange, yearsOpen: Boolean, toggleYears: () -> Unit, show: (JalaliMonth) -> Unit) {
    val c = LocalTheme.current.colors
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val title = names.title(month)
    val yearLabel = t("calendar.year")
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        MonthArrow(t("calendar.prevMonth"), if (rtl) Lucide.ChevronRight else Lucide.ChevronLeft, month.firstDay > days.first, "jalali-previous") { show(month + -1) }
        Row(Modifier.weight(1f).heightIn(min = TOUCH).clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClickLabel = yearLabel, onClick = toggleYears)
            .testTag("jalali-title").semantics(mergeDescendants = true) { heading(); liveRegion = LiveRegionMode.Polite },
            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = rnText(17, 700), color = c.text, textAlign = TextAlign.Center, modifier = Modifier.weight(1f, fill = false))
            Icon(if (yearsOpen) Lucide.ChevronUp else Lucide.ChevronDown, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
        }
        MonthArrow(t("calendar.nextMonth"), if (rtl) Lucide.ChevronLeft else Lucide.ChevronRight, month.days.last < days.last, "jalali-next") { show(month + 1) }
    }
}

@Composable
private fun MonthArrow(label: String, icon: ImageVector, enabled: Boolean, tag: String, go: () -> Unit) {
    Box(Modifier.size(TOUCH).clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = go).fade(if (enabled) 1f else DISABLED_ALPHA)
        .semantics { contentDescription = label }.testTag(tag), contentAlignment = Alignment.Center) {
        Icon(icon, null, tint = LocalTheme.current.colors.text, modifier = Modifier.size(22.dp))
    }
}

@Composable
private fun MonthDays(names: JalaliNames, month: JalaliMonth, days: LongRange, today: Long, chosen: Long, choose: (Long) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).clearAndSetSemantics { }) {
        for (name in names.weekdaysFromStart()) {
            Text(name, style = rnText(12, 600), color = LocalTheme.current.colors.secondaryText, textAlign = TextAlign.Center, maxLines = 1, modifier = Modifier.weight(1f))
        }
    }
    for (week in monthCells(month, names.weekStart).chunked(7)) {
        Row(Modifier.fillMaxWidth().height(TOUCH)) {
            for (day in week) {
                if (day == null) Spacer(Modifier.weight(1f))
                else Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { DayCell(names, day, day == today, day == chosen, day in days) { choose(day) } }
            }
        }
    }
}

@Composable
private fun DayCell(names: JalaliNames, day: Long, isToday: Boolean, isChosen: Boolean, enabled: Boolean, choose: () -> Unit) {
    val c = LocalTheme.current.colors
    val spoken = if (isToday) "${names.spoken(day)}, ${t("calendar.today")}" else names.spoken(day)
    Box(Modifier.size(TOUCH).clip(CircleShape).selectable(isChosen, enabled, Role.Button, onClick = choose).semantics { contentDescription = spoken }.testTag("jalali-day-${isoDay(day)}")
        .fade(if (enabled) 1f else DISABLED_ALPHA).padding(3.dp).background(if (isChosen) c.tint else Color.Transparent, CircleShape)
        .then(if (isToday) Modifier.rnBorder(1.dp, c.tint, CircleShape) else Modifier), contentAlignment = Alignment.Center) {
        Text("${jalaliDate(day).day}", style = rnText(15, if (isToday || isChosen) 700 else 400), maxLines = 1,
            color = if (isChosen) c.onTint else if (isToday) c.tint else c.text, modifier = Modifier.clearAndSetSemantics { })
    }
}

@Composable
private fun YearGrid(month: JalaliMonth, days: LongRange, show: (JalaliMonth) -> Unit) {
    val c = LocalTheme.current.colors
    val first = JalaliMonth.of(days.first)
    val last = JalaliMonth.of(days.last)
    val years = (first.year..last.year).toList()
    val state = rememberLazyGridState(((month.year - first.year) / YEAR_COLUMNS - 2).coerceAtLeast(0) * YEAR_COLUMNS)
    LazyVerticalGrid(GridCells.Fixed(YEAR_COLUMNS), Modifier.fillMaxWidth().height(TOUCH * 6).testTag("jalali-years"), state) {
        items(years) { year ->
            val shown = year == month.year
            Box(Modifier.heightIn(min = TOUCH).clip(CircleShape)
                .selectable(shown, role = Role.Button) { show(minOf(maxOf(JalaliMonth(year, month.month), first, MONTH_ORDER), last, MONTH_ORDER)) }
                .padding(4.dp).background(if (shown) c.tint else Color.Transparent, CircleShape).padding(vertical = 4.dp), contentAlignment = Alignment.Center) {
                Text("$year", style = rnText(16, if (shown) 700 else 400), color = if (shown) c.onTint else c.text)
            }
        }
    }
}

private val MONTH_ORDER = compareBy<JalaliMonth>({ it.year }, { it.month })

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PickerButtons(todayAllowed: Boolean, goToday: () -> Unit, cancel: () -> Unit, confirm: () -> Unit) {
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        PickerButton(t("calendar.today"), todayAllowed, "jalali-today", goToday)
        Row {
            PickerButton(t("common.cancel"), true, "jalali-cancel", cancel)
            PickerButton(t("common.ok"), true, "jalali-ok", confirm)
        }
    }
}

@Composable
private fun PickerButton(label: String, enabled: Boolean, tag: String, press: () -> Unit) {
    Box(Modifier.heightIn(min = TOUCH).widthIn(min = TOUCH).clip(RoundedCornerShape(12.dp)).clickable(enabled = enabled, role = Role.Button, onClick = press)
        .fade(if (enabled) 1f else DISABLED_ALPHA).testTag(tag).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
        Text(label, style = rnText(15, 700), color = LocalTheme.current.colors.tint, maxLines = 1)
    }
}
