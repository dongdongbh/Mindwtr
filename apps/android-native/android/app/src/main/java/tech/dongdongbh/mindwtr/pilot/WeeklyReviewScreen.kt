package tech.dongdongbh.mindwtr.pilot

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import java.util.UUID


private fun stepIcon(id: String): ImageVector = when (id) {
    "inbox" -> Lucide.Inbox
    "stale" -> Lucide.History
    "calendar" -> Lucide.Calendar
    "waiting" -> Lucide.Clock
    "contexts" -> Lucide.Tag
    "projects" -> Lucide.FolderOpen
    "someday" -> Lucide.Lightbulb
    else -> Lucide.CheckCircle2
}


@Composable
fun WeeklyReview(model: InboxViewModel) = with(model.menu) {
    val theme = LocalTheme.current
    val c = theme.colors
    val shown = page
    val view = shown?.view
    val labels = view?.optJSONObject("labels")
    DisposableEffect(Unit) {
        onDispose {
            if (screen != MenuScreen.Weekly) {
                editOwn("weekly") { remove("keepProjectsStep") }
                model.projectDetails.dismissReviewCompletion()
            }
        }
    }
    var sharing by remember { mutableStateOf<ShareCardState?>(null) }
    sharing?.let { card -> return@with ShareCardSheet(model, card) { sharing = null } }
    val covered = dialog?.optString("kind") in WEEKLY_PROJECT_DIALOGS
    Column(Modifier.fillMaxSize().background(c.bg).then(if (covered) Modifier.clearAndSetSemantics { testTag = "weekly-review" } else Modifier.testTag("weekly-review"))) {
        val current = view?.optJSONObject("step")
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            val close = labels?.optString("closeLabel") ?: t("common.close")
            Box(Modifier.size(32.dp).clickable(enabled = model.failedAction == null, role = Role.Button) { closeScreen() }.semantics { contentDescription = close },
                contentAlignment = Alignment.Center) { Icon(Lucide.X, null, tint = c.text, modifier = Modifier.size(22.dp)) }
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
                current?.let {
                    Icon(stepIcon(it.getString("id")), null, tint = c.text, modifier = Modifier.size(18.dp))
                    Text(it.getString("title"), style = rnText(18, 600), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() }.testTag("review-step-title"))
                }
            }
            Text(current?.optString("indicator").orEmpty(), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.testTag("review-step-indicator"))
        }
        Rule()
        Box(Modifier.fillMaxWidth().height(4.dp).background(c.border)) {
            Box(Modifier.fillMaxWidth(((current?.optDouble("progress") ?: 0.0) / 100.0).coerceIn(0.0, 1.0).toFloat()).fillMaxHeight().background(theme.reviewProgress))
        }
        view?.let { StepRail(it) }
        model.error?.let { message ->
            FailureBanner(message) {
                if (model.failedAction == null) RetryButton({ retryRead() }, !model.busy, "read-retry")
                else OwedRetry(model)
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (shown != null && labels != null) LazyColumn(Modifier.fillMaxSize().testTag("review-step-scroll"), contentPadding = PaddingValues(20.dp)) {
                weeklyContent(model, shown, labels)
                if (shown.items.size < shown.total) item(key = "more") {
                    if (current?.optString("id") == "someday" || current?.optString("id") == "completed") {
                        TextButton(onClick = { loadMore() }, enabled = idle, modifier = Modifier.testTag("weekly-review-more")) { Text(t("common.more")) }
                    } else MoreRow(model)
                }
                if (current?.optString("id") == "completed") item(key = "completedMindSweep") { CompletedMindSweep(model, labels) }
            }
            ToastCard(model, Modifier.align(Alignment.BottomCenter).padding(bottom = 16.dp))
        }
        Rule()
        if (view != null && labels != null) Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween) {
            val finish = view.optJSONObject("finish")
            if (finish != null) {

                val shape = RoundedCornerShape(12.dp)
                Row(Modifier.padding(end = 12.dp).weight(1f, fill = false).heightIn(min = 48.dp).clip(shape).rnBorder(1.dp, c.border, shape)
                    .clickable(enabled = model.failedAction == null, role = Role.Button) { sharing = ShareCardState() }
                    .semantics { contentDescription = finish.getString("shareLabel") }.testTag("review-share-card-button").padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Lucide.Share2, null, tint = c.text, modifier = Modifier.size(18.dp))
                    Text(finish.getString("shareLabel"), style = rnText(15, 600), color = c.text, textAlign = TextAlign.Center, maxLines = 2)
                }

                val activity = androidx.activity.compose.LocalActivity.current
                PrimaryButton(finish.getString("label"), Modifier.weight(1f), model.failedAction == null) {
                    finishReview()
                    requestStoreReviewAfterWeeklyReview(model, activity)
                }
            } else {
                val back = view.getJSONObject("back")
                val previous = back.menuText("checkpoint")
                val backLabel = back.getString("label")
                Text("← $backLabel", style = rnText(16, 400), color = c.secondaryText, modifier = Modifier
                    .clickable(enabled = previous != null && idle, role = Role.Button) { previous?.let { step(it) } }
                    .semantics { contentDescription = backLabel; if (previous == null) disabled() }.fade(if (previous == null) 0.5f else 1f).padding(12.dp))
                view.optJSONObject("next")?.let { next ->
                    val label = next.getString("label")
                    PrimaryButton("$label →", Modifier, idle, label) { step(next.getString("checkpoint")) }
                }
            }
        }
    }
}


@Composable
fun Rule() = Box(Modifier.fillMaxWidth().height(1.dp).background(LocalTheme.current.colors.border))


@Composable
fun PrimaryButton(label: String, modifier: Modifier, enabled: Boolean, description: String = label, onClick: () -> Unit) {
    val theme = LocalTheme.current
    Box(modifier.fade(if (enabled) 1f else 0.5f).heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(theme.filledBg).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .semantics { contentDescription = description }.padding(horizontal = 32.dp, vertical = 14.dp), contentAlignment = Alignment.Center) {
        Text(label, style = rnText(16, 600), color = theme.filledText, textAlign = TextAlign.Center)
    }
}


@Composable
private fun StepRail(view: JSONObject) {
    val theme = LocalTheme.current
    val c = theme.colors
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (step in view.menuObjects("rail")) {
            val state = step.getString("state")
            val current = state == "current"
            val complete = state == "complete"
            val number = step.getInt("number")
            Row(Modifier.widthIn(min = 104.dp, max = 148.dp).height(32.dp).clip(CircleShape)
                .background(if (current) theme.railCurrent else if (complete) theme.railDone else c.filterBg)
                .rnBorder(1.dp, if (current) c.tint else if (complete) theme.railDoneBorder else c.border, CircleShape).padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.size(18.dp).clip(CircleShape).background(if (current) c.tint else c.cardBg), contentAlignment = Alignment.Center) {
                    if (complete) Icon(Lucide.CheckCircle2, null, tint = c.text, modifier = Modifier.size(12.dp))
                    else Text("$number", style = rnText(10, 800), color = if (current) c.onTint else c.text)
                }
                Text(step.getString("title"), style = rnText(12, 700), color = if (current) c.text else c.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
    Rule()
}


@Composable
private fun ReviewAnalysisCard(model: InboxViewModel, labels: JSONObject) {
    val c = LocalTheme.current.colors
    val ai = model.ai
    val analysis = ai.review
    val running = ai.working == "review"
    Column(Modifier.padding(top = 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Lucide.Sparkles, null, tint = c.text, modifier = Modifier.size(18.dp))
            Text(labels.getString("aiDesc"), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.weight(1f))
        }

        PrimaryButton(labels.getString(if (running) "aiRunning" else "aiRun"), Modifier.padding(top = 12.dp).wideButton().testTag("review-ai-run"), !running) { ai.runAnalysis() }
        analysis.error?.let { Text(it, style = rnText(14, 400), color = c.danger, modifier = Modifier.padding(top = 12.dp, bottom = 16.dp).testTag("review-ai-error")) }
        if (analysis.ran && !running && analysis.suggestions.isEmpty() && analysis.error == null) {
            Text(labels.getString("aiEmpty"), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.padding(top = 12.dp, bottom = 16.dp))
        }
        for (suggestion in analysis.suggestions) {
            val id = suggestion.getString("id")
            val actionable = suggestion.getBoolean("actionable")
            val selected = id in analysis.selected
            val title = suggestion.getString("title")
            val shape = RoundedCornerShape(10.dp)
            Row(Modifier.padding(bottom = 10.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
                .clickable(enabled = actionable, role = Role.Checkbox) { ai.toggleSuggestion(id) }
                .semantics { contentDescription = title; this.selected = selected }.testTag("review-ai-suggestion").padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                val box = RoundedCornerShape(4.dp)
                Box(Modifier.padding(top = 2.dp).size(18.dp).clip(box).then(if (selected) Modifier.background(c.tint) else Modifier).rnBorder(1.dp, c.border, box),
                    contentAlignment = Alignment.Center) {
                    if (selected) Icon(Lucide.CheckBold, null, tint = c.onTint, modifier = Modifier.size(12.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(title, style = rnText(15, 600), color = c.text)
                    Text(suggestion.getString("meta"), style = rnText(12, 400), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
                }
            }
        }
        if (analysis.suggestions.isNotEmpty()) {
            PrimaryButton("${labels.getString("aiApply")} (${analysis.selected.size})", Modifier.padding(top = 12.dp).wideButton().testTag("review-ai-apply"),
                reviewAIApplyEnabled(model.menu.idle, analysis.selected, analysis.suggestions)) { ai.applySuggestions() }
        }
    }
}


private fun LazyListScope.stepHeading(icon: ImageVector, title: String, hint: String?) = item(key = "heading") {
    val c = LocalTheme.current.colors
    Column {
        Row(Modifier.padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(icon, null, tint = c.text, modifier = Modifier.size(22.dp))
            Text(title, style = rnText(24, 700), color = c.text, modifier = Modifier.semantics { heading() })
        }
        hint?.let { Text(it, style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.padding(bottom = 16.dp)) }
    }
}


@Composable
private fun ReviewRow(model: InboxViewModel, row: TaskRow) = with(model.menu) {
    TaskRowItem(model, row, status = RowStatus.Icon, details = true, actions = RowActions(
        status = { status -> act("reviewAction", setTaskStatus(row.id, status, row.taskRevision)) },
        delete = { act("reviewAction", trashTask(row.id, row.taskRevision)) },
    ))
}


private fun LazyListScope.emptyLine(text: String, icon: ImageVector? = null) = item(key = "empty") {
    val c = LocalTheme.current.colors
    Column(Modifier.fillMaxWidth().padding(vertical = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        icon?.let { Icon(it, null, tint = c.secondaryText, modifier = Modifier.padding(bottom = 12.dp).size(48.dp)) }
        Text(text, style = rnText(16, 400), color = c.secondaryText, textAlign = TextAlign.Center)
    }
}


@OptIn(ExperimentalLayoutApi::class)
private fun LazyListScope.weeklyContent(model: InboxViewModel, shown: MenuPage, labels: JSONObject) {
    val menu = model.menu
    val content = shown.view.getJSONObject("content")
    val rows = { list: List<MenuItem> -> items(list, key = { it.key }) { item -> item.row?.let { ReviewRow(model, it) } } }
    when (content.getString("step")) {
        "inbox" -> {
            item(key = "inbox") {
                val theme = LocalTheme.current
                val c = theme.colors
                Column(Modifier.padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    content.menuText("countLabel")?.let { count ->
                        Text(count, style = rnText(18, 600), color = c.text)
                        Text(labels.getString("inboxHint"), style = rnText(14, 400, 20), color = c.secondaryText)
                        val process = labels.getString("processInbox")
                        Row(Modifier.wideButton().heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(theme.filledBg)
                            .clickable(enabled = menu.idle, role = Role.Button) { model.openProcessing() }.semantics { contentDescription = process }
                            .padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
                            Icon(Lucide.PlayFilled, null, tint = theme.filledText, modifier = Modifier.size(18.dp))
                            Text(process, style = rnText(15, 600), color = theme.filledText)
                        }
                    }
                    MindSweepLink(labels.getString("mindSweep"), enabled = menu.idle) { menu.openMindSweep() }
                }
            }
            rows(shown.items)
            content.menuText("empty")?.let { emptyLine(it, Lucide.CheckCircle2Thin) }
        }
        "stale" -> {
            stepHeading(Lucide.History, labels.getString("stale"), labels.getString("staleDesc"))

            projectEntries(model, shown.items, labels)
            val projects = shown.collection("staleProjects")
            items(projects, key = { "stale:${it.getString("id")}" }) { project -> InfoCard(project.getString("title"), project.getString("daysLabel")) }
            if (projects.size < shown.collectionTotal("staleProjects")) item(key = "stale-more") { MoreChip(menu.idle) { menu.loadCollection("staleProjects") } }
            if (content.getJSONObject("ai").getBoolean("enabled")) item(key = "ai") { ReviewAnalysisCard(model, labels) }
        }
        "calendar" -> {
            stepHeading(Lucide.Calendar, labels.getString("calendar"), null)
            item(key = "calendar") {
                val c = LocalTheme.current.colors
                Column {
                    val shape = RoundedCornerShape(8.dp)
                    Text(labels.getString("addTask"), style = rnText(13, 600), color = c.text, modifier = Modifier.padding(bottom = 10.dp).clip(shape).rnBorder(1.dp, c.border, shape)
                        .clickable(enabled = menu.idle, role = Role.Button) { model.openCapture() }.padding(horizontal = 10.dp, vertical = 6.dp))
                    Text(labels.getString("calendarDesc"), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.padding(bottom = 16.dp))
                    CalendarColumn(labels.getString("calendarUpcoming")) {
                        content.menuText("notice")?.let { Text(it, style = rnText(12, 400), color = c.secondaryText) }
                        for (day in content.menuObjects("days")) DayCard(menu, day, labels)
                    }
                    CalendarColumn(labels.getString("calendarTasks"), Modifier.padding(top = 12.dp)) {
                        content.menuText("tasksEmpty")?.let { Text(it, style = rnText(12, 400), color = c.secondaryText) }
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            for (task in content.menuObjects("tasks")) InfoCard(task.getString("title"), task.getString("meta"))
                        }
                    }
                }
            }
        }
        "waiting" -> {
            stepHeading(Lucide.Clock, labels.getString("waitingDesc"), labels.getString("waitingGuide"))
            content.menuText("empty")?.let { emptyLine(it) }

            val split = shown.items.indexOfFirst { it.json.optBoolean("scheduled") }.takeIf { it >= 0 } ?: shown.items.size
            val later = shown.items.subList(split, shown.items.size)
            val reactivate = labels.getString("reactivate")
            deferredRows(model, shown.items.subList(0, split), reactivate)
            content.optJSONObject("scheduled")?.let { scheduled ->
                val open = menu.own("weekly").optBoolean("scheduled")
                item(key = "scheduled") {
                    val c = LocalTheme.current.colors
                    val label = scheduled.getString("label")
                    Row(Modifier.padding(top = 12.dp).clickable(role = Role.Button) { menu.editOwn("weekly") { put("scheduled", !open) } }
                        .semantics { contentDescription = label }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Icon(if (open) Lucide.ChevronDown else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
                        Text(label.uppercase(), style = rnText(12, 600, letterSpacing = 0.5f), color = c.secondaryText)
                    }
                }
                if (open) deferredRows(model, later, reactivate)
            }
        }
        "someday" -> {
            stepHeading(Lucide.Lightbulb, labels.getString("somedayDesc"), labels.getString("somedayGuide"))
            content.menuText("empty")?.let { emptyLine(it) }
            somedayEntries(model, shown.items, labels.getString("reactivate"))
        }
        "contexts" -> {
            stepHeading(Lucide.Tag, labels.getString("contexts"), labels.getString("contextsDesc"))
            content.menuText("empty")?.let { emptyLine(it) }
            items(shown.items, key = { it.key }) { item -> ContextCard(model, shown, item.json, content.getInt("previewCount"), labels) }
        }
        "projects" -> {
            stepHeading(Lucide.FolderOpen, labels.getString("projectsDesc"), labels.getString("projectsGuide"))
            content.menuText("empty")?.let { emptyLine(it) }
            projectEntries(model, shown.items, labels, rowMenu = true)
        }
        else -> {
            item(key = "completed") { CompletedStep(content, labels) }
            content.optJSONObject("week")?.let { week -> reviewRecap(menu, shown, week, labels) }
        }
    }
}


private fun LazyListScope.somedayEntries(model: InboxViewModel, entries: List<MenuItem>, reactivate: String) {
    val menu = model.menu
    val weekly = menu.own("weekly")
    val collapsed = weekly.optJSONObject("collapsedSomedaySections")
    val future = weekly.optJSONObject("somedayScheduledSections")
    var nextHeader = 0
    while (nextHeader < entries.size) {
        val entry = entries[nextHeader]
        val header = entry.json
        val sectionId = header.getString("sectionId")
        val start = nextHeader + 1
        val count = header.getInt("count")
        val futureCount = header.getInt("scheduledCount")
        nextHeader = minOf(start + count, entries.size)
        val scheduledStart = minOf(start + count - futureCount, nextHeader)
        val open = collapsed?.optBoolean(sectionId) != true
        item(key = entry.key) {
            ReviewDisclosure("${header.getString("title")} ($count)", open, menu.idle, "weekly-someday-section-$sectionId") { expand ->
                menu.editOwn("weekly") {
                    val sections = optJSONObject("collapsedSomedaySections") ?: JSONObject()
                    if (expand) sections.remove(sectionId) else sections.put(sectionId, true)
                    put("collapsedSomedaySections", sections)
                }
            }
        }
        if (!open) continue
        deferredRows(model, entries.subList(start, scheduledStart), reactivate)
        if (futureCount > 0) {
            val expanded = future?.optBoolean(sectionId) == true
            item(key = "somedayScheduled:$sectionId") {
                ReviewDisclosure(header.getString("scheduledLabel"), expanded, menu.idle, "weekly-someday-scheduled-$sectionId", Modifier.padding(start = 12.dp)) {
                    menu.editOwn("weekly") {
                        val sections = optJSONObject("somedayScheduledSections") ?: JSONObject()
                        if (it) sections.put(sectionId, true) else sections.remove(sectionId)
                        put("somedayScheduledSections", sections)
                    }
                }
            }
            if (expanded) deferredRows(model, entries.subList(scheduledStart, nextHeader), reactivate)
        }
    }
}


private fun LazyListScope.deferredRows(model: InboxViewModel, entries: List<MenuItem>, reactivate: String) {
    items(entries, key = { it.key }) { entry ->
        if (entry.type == "somedayProject" || entry.type == "waitingProject") Box(Modifier.padding(bottom = TaskRowGap)) { ParkedProject(model, entry.json, reactivate) }
        else entry.row?.let { ReviewRow(model, it) }
    }
}


@Composable
private fun ReviewDisclosure(label: String, open: Boolean, enabled: Boolean, tag: String, modifier: Modifier = Modifier, change: (Boolean) -> Unit) {
    val c = LocalTheme.current.colors
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(open, enabled = enabled, role = Role.Button, onValueChange = change)
        .testTag(tag).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(if (open) Lucide.ChevronDown else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
        Text(label, style = rnText(14, 600), color = c.text)
    }
}


@OptIn(ExperimentalLayoutApi::class)
private fun LazyListScope.reviewRecap(menu: MenuModel, page: MenuPage, week: JSONObject, labels: JSONObject) {
    val groupBy = page.params.menuText("recapGroupBy")
    item(key = "recap") {
        val c = LocalTheme.current.colors
        Column(Modifier.fillMaxWidth()) {
            ReviewDisclosure(labels.getString("details"), groupBy != null, menu.idle, "weekly-review-recap") {
                menu.setRecapGroupBy(if (it) "project" else null)
            }
            if (groupBy != null) {
                Text(week.getString("rangeLabel"), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.testTag("weekly-review-recap-range"))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for ((axis, label) in listOf("project" to "groupByProject", "area" to "groupByArea")) {
                        val active = groupBy == axis
                        TextButton(onClick = { menu.setRecapGroupBy(axis) }, enabled = menu.idle,
                            colors = ButtonDefaults.textButtonColors(containerColor = if (active) c.tint else c.filterBg,
                                contentColor = if (active) c.onTint else c.text),
                            modifier = Modifier.semantics { selected = active }.testTag("weekly-review-recap-$axis")) {
                            Text(labels.getString(label))
                        }
                    }
                }
            }
        }
    }
    if (groupBy != null) items(page.items, key = { it.key }) { entry ->
        val c = LocalTheme.current.colors
        val title = entry.json.getString("title")
        if (entry.type == "recapGroup") {
            Text("$title (${entry.json.getInt("count")})", style = rnText(14, 700), color = c.text,
                modifier = Modifier.padding(top = 12.dp, bottom = 4.dp).semantics { heading() })
        } else {
            Text(title, style = rnText(14, 400), color = c.text, modifier = Modifier.padding(start = 12.dp, top = 4.dp, bottom = 4.dp))
        }
    }
}


@Composable
private fun InfoCard(title: String, meta: String) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().clip(shape).rnBorder(1.dp, c.border, shape).padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = rnText(14, 600), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(meta, style = rnText(12, 400), color = c.secondaryText)
    }
}


@Composable
private fun CalendarColumn(title: String, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(10.dp)
    Column(modifier.fillMaxWidth().heightIn(min = 140.dp).clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title.uppercase(), style = rnText(12, 700, letterSpacing = 0.4f), color = c.secondaryText)
        content()
    }
}


@Composable
private fun DayCard(menu: MenuModel, day: JSONObject, labels: JSONObject) {
    val c = LocalTheme.current.colors
    val key = day.getString("key")
    val open = menu.own("weekly").optJSONObject("days")?.optBoolean(key) == true
    val events = day.getJSONObject("events").menuObjects("items")
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().clip(shape).rnBorder(1.dp, c.border, shape).padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(day.getString("title"), style = rnText(12, 700), color = c.secondaryText)
        for (event in if (open) events else events.take(day.getInt("previewCount"))) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(event.getString("timeLabel"), style = rnText(12, 400), color = c.secondaryText)
                Text(event.getString("title"), style = rnText(14, 600), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        day.menuText("moreLabel")?.let { more ->
            Text(if (open) labels.getString("less") else more, style = rnText(12, 400).copy(textDecoration = TextDecoration.Underline), color = c.secondaryText,
                modifier = Modifier.clickable(role = Role.Button) { menu.editOwn("weekly") { put("days", (optJSONObject("days") ?: JSONObject()).put(key, !open)) } })
        }
    }
}


@Composable
private fun ContextCard(model: InboxViewModel, shown: MenuPage, card: JSONObject, preview: Int, labels: JSONObject) {
    val menu = model.menu
    val c = LocalTheme.current.colors
    val context = card.getString("context")
    val name = "contextTasks:$context"
    val open = menu.own("weekly").optJSONObject("contexts")?.optBoolean(context) == true
    val tasks = shown.collection(name)
    val shape = RoundedCornerShape(10.dp)
    Column(Modifier.padding(bottom = 10.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween) {
            Text(context, style = rnText(14, 700), color = c.text)
            Text("${shown.collectionTotal(name)}", style = rnText(12, 600), color = c.secondaryText)
        }
        for (task in if (open) tasks else tasks.take(preview)) {
            Text(task.getString("title"), style = rnText(13, 500), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth().rnBorderTop(c.border).clickable(enabled = menu.idle, role = Role.Button) { model.openEditor(task.getString("id")) }
                    .padding(horizontal = 10.dp, vertical = 8.dp))
        }
        if (open && tasks.size < shown.collectionTotal(name)) Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) { MoreChip(menu.idle) { menu.loadCollection(name) } }
        card.menuText("moreLabel")?.let { more ->
            Text(if (open) labels.getString("less") else more, style = rnText(12, 400), color = c.secondaryText, modifier = Modifier
                .clickable(role = Role.Button) { menu.editOwn("weekly") { put("contexts", (optJSONObject("contexts") ?: JSONObject()).put(context, !open)) } }
                .padding(start = 10.dp, end = 10.dp, top = 2.dp, bottom = 8.dp))
        }
    }
}


private const val PROJECT_NAME_SIZE = 16
private const val READABLE_NAME_EMS = 5.75f

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProjectCard(model: InboxViewModel, project: JSONObject, labels: JSONObject, rowMenu: Boolean) {
    val menu = model.menu
    val c = LocalTheme.current.colors
    val id = project.getString("id")
    val title = project.getString("title")
    val expanded = project.getBoolean("expanded")
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.padding(bottom = 8.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
        .clickable(enabled = menu.idle, role = Role.Button) { menu.expandProject(id) }.semantics { contentDescription = title }.padding(12.dp)) {
        val readableName = with(LocalDensity.current) { PROJECT_NAME_SIZE.sp.toDp() * READABLE_NAME_EMS }
        FlowRow(Modifier.padding(bottom = 4.dp).fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalArrangement = Arrangement.spacedBy(8.dp),
            itemVerticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.padding(end = 8.dp).size(12.dp).clip(CircleShape).background(LocalTheme.current.identityColorOrNull(project.menuText("areaColor")) ?: c.tint))
                Text(title, style = rnText(PROJECT_NAME_SIZE, 600), color = c.text, modifier = Modifier.weight(1f).widthIn(min = readableName))
            }
            FlowRow(Modifier.width(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(8.dp),
                itemVerticalAlignment = Alignment.CenterVertically) {
                val small = RoundedCornerShape(8.dp)
                Text(labels.getString("addTask"), style = rnText(12, 600), color = c.text, modifier = Modifier.clip(small).rnBorder(1.dp, c.border, small)
                    .clickable(enabled = menu.idle, role = Role.Button) { menu.openProjectTask(id, title) }.padding(horizontal = 8.dp, vertical = 4.dp))
                val badge = project.getJSONObject("badge")
                Text(badge.getString("label"), style = rnText(12, 500), color = coreColorOrNull(badge.getString("color")) ?: c.text,
                    modifier = Modifier.clip(RoundedCornerShape(12.dp)).background(coreColorOrNull(badge.getString("background")) ?: c.filterBg).padding(horizontal = 8.dp, vertical = 4.dp))
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(project.getString("countLabel"), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.weight(1f).padding(start = 20.dp))
            if (rowMenu) {
                val more = "${t("common.more")}: $title"
                Box(Modifier.size(48.dp).clickable(enabled = menu.idle, role = Role.Button) { menu.openWeeklyProject(WEEKLY_PROJECT_DIALOG, id, title) }
                    .semantics { contentDescription = more }.testTag("review-project-menu-$id"), contentAlignment = Alignment.Center) {
                    Icon(Lucide.MoreHorizontal, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
                }
            }
            Text(if (expanded) "▾" else "▸", style = rnText(12, 400), color = c.secondaryText, modifier = Modifier.padding(start = 8.dp))
        }
    }
}


private fun LazyListScope.projectEntries(model: InboxViewModel, list: List<MenuItem>, labels: JSONObject, rowMenu: Boolean = false) {
    var open: JSONObject? = null
    list.forEachIndexed { index, entry ->
        val row = entry.row
        val id = open?.getString("id")
        if (entry.type == "later") {
            val inOpen = id != null && entry.json.menuText("projectId") == id
            item(key = "later:${entry.key}") { if (inOpen) ExpandedTask { ReviewLater(model, entry.json, "weekly") } else ReviewLater(model, entry.json, "weekly") }
        } else if (row == null) {
            open = entry.json.takeIf { it.getBoolean("expanded") }
            item(key = entry.key) { ProjectCard(model, entry.json, labels, rowMenu) }
        } else if (id != null && entry.json.menuText("projectId") == id) {
            item(key = "$id:${entry.key}") { ExpandedTask { ReviewRow(model, row) } }
        } else item(key = entry.key) { ReviewRow(model, row) }

        val card = open ?: return@forEachIndexed
        val next = list.getOrNull(index + 1)
        if (next != null && (next.row != null || next.type == "later") && next.json.menuText("projectId") == card.getString("id")) return@forEachIndexed
        item(key = "open:${card.getString("id")}") {
            ExpandedTask { Column(Modifier.padding(bottom = 8.dp)) { OpenProjectLink(model, card); CompleteProjectLink(model, card) } }
        }
        open = null
    }
}


@Composable
private fun OpenProjectLink(model: InboxViewModel, project: JSONObject) {
    val menu = model.menu
    val c = LocalTheme.current.colors
    val label = project.getString("openLabel")
    Row(Modifier.clickable(enabled = menu.idle, role = Role.Button) { menu.openProjects(project.getString("id")) }
        .semantics { contentDescription = label }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(Lucide.FolderOpen, null, tint = c.tint, modifier = Modifier.size(14.dp))
        Text(label, style = rnText(13, 600), color = c.tint, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}


@Composable
private fun CompleteProjectLink(model: InboxViewModel, project: JSONObject) {
    val menu = model.menu
    val c = LocalTheme.current.colors
    val id = project.getString("id")
    val label = t("projects.complete")
    Row(Modifier.fade(if (menu.idle) 1f else 0.5f).clickable(enabled = menu.idle, role = Role.Button) {
        model.projectDetails.askCompleteFromReview(id)
    }.semantics { contentDescription = label }.testTag("review-complete-project-$id").padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(Lucide.CheckCircle2, null, tint = c.tint, modifier = Modifier.size(14.dp))
        Text(label, style = rnText(13, 600), color = c.tint, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}


internal const val WEEKLY_COMPLETE_DIALOG = "weeklyComplete"
internal const val WEEKLY_PROJECT_DIALOG = "weeklyProject"
internal const val WEEKLY_RENAME_DIALOG = "weeklyProjectRename"
internal const val WEEKLY_AREA_DIALOG = "weeklyProjectArea"
private val WEEKLY_PROJECT_DIALOGS = setOf(WEEKLY_COMPLETE_DIALOG, WEEKLY_PROJECT_DIALOG, WEEKLY_RENAME_DIALOG, WEEKLY_AREA_DIALOG)


@Composable
fun WeeklyProjectMenu(model: InboxViewModel, open: JSONObject) {
    val menu = model.menu
    val id = open.getString("projectId")
    val title = open.getString("projectTitle")
    PickerCard(title, { menu.keepDialog(null) }, "review-project-menu-sheet") {
        AreaRow(t("common.rename"), null, enabled = menu.idle, tag = "review-project-menu-rename") { menu.openWeeklyProject(WEEKLY_RENAME_DIALOG, id, title) }
        AreaRow(t("review.aiAction.someday"), null, enabled = menu.idle, tag = "review-project-menu-someday") { model.projectDetails.parkFromReview(id) }
        AreaRow(t("projects.areaLabel"), null, enabled = menu.idle, tag = "review-project-menu-area") { model.projectDetails.askAreaFromReview(open) }
    }
}


@Composable
fun WeeklyProjectAreas(model: InboxViewModel, open: JSONObject) {
    val menu = model.menu
    val options = open.getJSONObject("options")
    val current = options.getJSONObject("project").menuText("areaId")
    val pick = { area: JSONObject? ->
        if (area?.getString("id") == current) menu.keepDialog(null) else model.projectDetails.moveToAreaFromReview(open.getString("projectId"), area)
    }
    PickerCard(t("projects.areaLabel"), { menu.keepDialog(null) }, "review-project-area-sheet") {
        AreaRow(options.getString("noAreaLabel"), null, enabled = menu.idle, tag = "review-project-area-none", chosen = current == null) { pick(null) }
        Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
            for (area in options.menuObjects("areas")) AreaRow(area.getString("label"), area, enabled = menu.idle,
                tag = "review-project-area-${area.getString("id")}", chosen = area.getString("id") == current) { pick(area) }
        }
    }
}


internal fun MenuModel.openWeeklyProject(dialog: String, projectId: String, title: String) = keepDialog(JSONObject().put("kind", dialog).put("projectId", projectId)
    .put("projectTitle", title).put("title", t("common.rename")).put("text", title).put("requestId", UUID.randomUUID().toString()))


@Composable
fun WeeklyProjectCompletePrompt(model: InboxViewModel, completion: JSONObject) {
    val theme = LocalTheme.current
    val c = theme.colors
    val details = model.projectDetails
    val enabled = model.menu.idle
    BackHandler { details.dismissReviewCompletion() }
    Box(Modifier.fillMaxSize().windowScrim(theme.promptScrim).pointerInput(Unit) { detectTapGestures { } }.dialogFrame().padding(horizontal = 20.dp),
        contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape).padding(16.dp).testTag("review-complete-project-prompt")) {
            Text(completion.getString("title"), style = rnText(18, 700), color = c.text, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() })
            Text(completion.getString("confirm"), style = rnText(13, 400), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
            Row(Modifier.padding(top = 14.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                PromptButton(t("common.cancel"), c.text, enabled, filled = false) { details.dismissReviewCompletion() }
                PromptButton(t("projects.complete"), theme.filledText, enabled, filled = true) { details.completeFromReview(completion.getString("projectId")) }
            }
        }
    }
}


@Composable
private fun ExpandedTask(content: @Composable () -> Unit) {
    val theme = LocalTheme.current
    Box(Modifier.padding(start = 12.dp).drawBehind { drawLine(theme.reviewProgress, Offset(1.dp.toPx(), 0f), Offset(1.dp.toPx(), size.height), 2.dp.toPx()) }
        .padding(start = 10.dp)) { content() }
}


@Composable
private fun CompletedStep(content: JSONObject, labels: JSONObject) {
    val c = LocalTheme.current.colors
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Lucide.PartyPopper, null, tint = c.tint, modifier = Modifier.padding(bottom = 20.dp).size(64.dp))
        Text(labels.getString("reviewComplete"), style = rnText(28, 700), color = c.text, textAlign = TextAlign.Center, modifier = Modifier.padding(bottom = 12.dp))
        Text(labels.getString("completeDesc"), style = rnText(16, 400), color = c.secondaryText, textAlign = TextAlign.Center,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 32.dp))
        val shape = RoundedCornerShape(10.dp)
        Column(Modifier.padding(bottom = 16.dp).fillMaxWidth().clip(shape).rnBorder(1.dp, c.border, shape).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            content.optJSONObject("week")?.let { week ->
                Column(Modifier.fillMaxWidth().rnBorderBottom(c.border).padding(bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(week.getString("heading"), style = rnText(14, 600), color = c.secondaryText)
                    val rows = week.getJSONArray("rows")
                    for (index in 0 until rows.length()) SummaryRow(true, rows.getString(index))
                }
            }
            for (check in content.menuObjects("checks")) SummaryRow(check.getBoolean("good"), check.getString("text"))
        }
    }
}

@Composable
private fun CompletedMindSweep(model: InboxViewModel, labels: JSONObject) {
    val c = LocalTheme.current.colors
    val card = RoundedCornerShape(12.dp)
    Column(Modifier.padding(vertical = 16.dp).fillMaxWidth().clip(card).background(c.cardBg).rnBorder(1.dp, c.border, card).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(labels.getString("mindSweepTitle"), style = rnText(15, 700), color = c.text)
            Text(labels.getString("mindSweepIntro"), style = rnText(13, 400, 19), color = c.secondaryText)
        }
        MindSweepLink(labels.getString("mindSweep"), bordered = true, enabled = model.menu.idle) { model.menu.openMindSweep() }
    }
}

@Composable
private fun SummaryRow(good: Boolean, text: String) {
    val c = LocalTheme.current.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (good) Icon(Lucide.CheckCircle2, null, tint = c.success, modifier = Modifier.size(16.dp))
        else Box(Modifier.size(8.dp).clip(CircleShape).background(c.warning))
        Text(text, style = rnText(14, 400), color = if (good) c.secondaryText else c.text, modifier = Modifier.weight(1f))
    }
}


@Composable
private fun MindSweepLink(label: String, bordered: Boolean = false, enabled: Boolean, action: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(18.dp)
    Row(Modifier.fade(if (enabled) 1f else 0.45f).heightIn(min = if (bordered) 36.dp else 44.dp).then(if (bordered) Modifier.clip(shape).rnBorder(1.dp, c.tint, shape) else Modifier)
        .clearAndSetSemantics { contentDescription = label; role = Role.Button; if (enabled) onClick { action(); true } else disabled() }
        .clickable(enabled = enabled, onClick = action).then(if (bordered) Modifier.padding(horizontal = 12.dp) else Modifier), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (bordered) 6.dp else 8.dp)) {
        Icon(Lucide.Brain, null, tint = c.tint, modifier = Modifier.size(if (bordered) 16.dp else 18.dp))
        Text(label, style = rnText(if (bordered) 13 else 15, if (bordered) 700 else 600), color = c.tint)
        if (!bordered) Icon(Lucide.ChevronRight, null, tint = c.tint, modifier = Modifier.size(16.dp))
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ProjectTaskPrompt(model: InboxViewModel, open: JSONObject) = with(model.menu) {
    val labels = page?.view?.optJSONObject("labels") ?: return
    val theme = LocalTheme.current
    val c = theme.colors
    val action = createAction()
    val owed = model.failedAction != null && model.failedAction == action
    val canSave = action != null && model.writable && !model.busy && (model.failedAction == null || owed)
    val text = open.optString("text")
    Box(Modifier.fillMaxSize().windowScrim(theme.promptScrim).pointerInput(Unit) { detectTapGestures { } }.windowImePadding().padding(horizontal = 20.dp),
        contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape).padding(16.dp)) {
            Text(labels.getString("addTask"), style = rnText(18, 700), color = c.text, modifier = Modifier.semantics { heading() })
            Text(open.getString("title"), style = rnText(13, 400), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
            val field = RoundedCornerShape(8.dp)
            BasicTextField(text, { typeDialog(it) }, enabled = !owed && !model.busy, singleLine = true, textStyle = rnText(15, 400).copy(color = c.text),
                cursorBrush = SolidColor(c.tint), keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (canSave) { keepDialog(JSONObject(open.toString()).put("edit", false)); saveCreate() } }),
                modifier = Modifier.padding(top = 12.dp).fillMaxWidth().focusRequester(focus).semantics { contentDescription = labels.getString("addTaskPlaceholder") }
                    .testTag("menu-dialog-field"),
                decorationBox = { inner ->
                    Box(Modifier.heightIn(min = 44.dp).clip(field).background(c.bg).rnBorder(1.dp, c.border, field).padding(10.dp), contentAlignment = Alignment.CenterStart) {
                        if (text.isEmpty()) Text(labels.getString("addTaskPlaceholder"), style = rnText(15, 400), color = c.secondaryText)
                        inner()
                    }
                })
            FlowRow(Modifier.padding(top = 14.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PromptButton(labels.getString("cancel"), c.text, !owed && !model.busy, filled = false) { keepDialog(null) }
                PromptButton(labels.getString("saveAndEdit"), c.text, canSave, filled = false) { keepDialog(JSONObject(open.toString()).put("edit", true)); saveCreate() }
                PromptButton(labels.getString("add"), theme.filledText, canSave, filled = true) { keepDialog(JSONObject(open.toString()).put("edit", false)); saveCreate() }
            }
        }
    }
}

@Composable
private fun PromptButton(label: String, color: Color, enabled: Boolean, filled: Boolean, onClick: () -> Unit) {
    val theme = LocalTheme.current
    val shape = RoundedCornerShape(8.dp)
    Text(label, style = rnText(14, 600), color = color, modifier = Modifier.fade(if (enabled) 1f else 0.5f).clip(shape)
        .then(if (filled) Modifier.background(theme.filledBg) else Modifier.rnBorder(1.dp, theme.colors.border, shape))
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = label }
        .padding(horizontal = 12.dp, vertical = 8.dp))
}


internal fun MenuModel.step(checkpoint: String) {
    val key = page?.view?.optString("storageKey")?.ifEmpty { null } ?: return
    if (screen == MenuScreen.Weekly) editOwn("weekly") { remove("recapGroupBy") }
    prefs.edit().putString(key, checkpoint).apply()
    reload(fresh = true)
}


internal fun MenuModel.finishReview() {
    val view = page?.view ?: return
    view.optJSONObject("finish")?.let { finish -> finish.menuText("lastReviewKey")?.let { prefs.edit().putString(it, finish.getString("lastReviewAt")).apply() } }
    prefs.edit().remove(view.getString("storageKey")).apply()
    if (screen == MenuScreen.Weekly) editOwn("weekly") {
        remove("recapGroupBy")
        remove("somedayScheduledSections")
        remove("collapsedSomedaySections")
    }
    closeScreen()
}


private fun MenuModel.setRecapGroupBy(groupBy: String?) {
    if (!idle || page?.view?.optJSONObject("content")?.optString("step") != "completed" || own("weekly").menuText("recapGroupBy") == groupBy) return
    editOwn("weekly") { put("recapGroupBy", groupBy) }
    reload(fresh = true)
}


internal fun MenuModel.expandProject(id: String) {
    editOwn("weekly") { put("expandedProjectId", if (optString("expandedProjectId") == id) JSONObject.NULL else id) }
    reload()
}


internal fun MenuModel.openProjectTask(projectId: String, title: String) = keepDialog(JSONObject().put("kind", "projectTask").put("projectId", projectId)
    .put("title", title).put("text", "").put("requestId", UUID.randomUUID().toString()))
