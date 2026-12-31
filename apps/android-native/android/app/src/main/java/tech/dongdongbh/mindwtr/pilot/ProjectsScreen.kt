package tech.dongdongbh.mindwtr.pilot

import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import android.view.HapticFeedbackConstants
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.background
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import org.json.JSONArray
import org.json.JSONObject
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource

data class ProjectRow(
    val id: String,
    val title: String,
    val status: String,

    val statusLabel: String,
    val isFocused: Boolean,
    val focusDisabled: Boolean,
    val activeTaskCount: Int,
    val nextActionTitle: String?,
    val focusedWithoutNextAction: Boolean,

    val projectRevision: String,
)
data class ProjectOpenTask(val id: String, val title: String)
data class ProjectGroup(val areaId: String?, val areaName: String?, val areaColor: String?, val areaIcon: String?, val projects: List<ProjectRow>)


val PROJECT_BUCKETS = listOf("active" to "projects.activeSection", "deferred" to "projects.deferredSection", "archived" to "projects.closed")


const val ALL_PROJECT_TAGS = "__all__"
const val NO_PROJECT_TAGS = "__none__"


data class ProjectsView(val buckets: Map<String, List<ProjectGroup>>, val moves: Map<String, Pair<Boolean, Boolean>> = emptyMap(),
                        val tags: List<String> = emptyList(), val hasUntagged: Boolean = false,
                        val openTasks: Map<String, List<ProjectOpenTask>> = emptyMap()) {
    fun title(id: String) = row(id)?.first?.title

    val expandableIds: Set<String> get() = buildSet { for (group in buckets["active"].orEmpty()) for (row in group.projects) if (row.activeTaskCount > 0) add(row.id) }

    fun withOpenTasks(json: JSONObject): ProjectsView {
        check(json.getInt("version") == 1) { "Unsupported core contract" }
        val projects = json.getJSONObject("projects")
        return copy(openTasks = projects.keys().asSequence().associateWith { id ->
            projects.getJSONArray(id).let { rows -> List(rows.length()) { rows.getJSONObject(it).let { row -> ProjectOpenTask(row.getString("id"), row.getString("title")) } } }
        })
    }

    fun row(id: String): Pair<ProjectRow, ProjectGroup>? = buckets.values.firstNotNullOfOrNull { groups ->
        groups.firstNotNullOfOrNull { group -> group.projects.firstOrNull { it.id == id }?.let { it to group } }
    }

    companion object {
        private fun JSONObject.text(name: String) = if (isNull(name)) null else getString(name)

        fun parse(json: JSONObject): ProjectsView {
            check(json.getInt("version") == 1) { "Unsupported core contract" }
            return ProjectsView(PROJECT_BUCKETS.associate { (bucket, _) ->
                bucket to json.getJSONArray(bucket).let { groups ->
                    List(groups.length()) { index ->
                        groups.getJSONObject(index).let { group ->
                            val rows = group.getJSONArray("projects")
                            ProjectGroup(group.text("areaId"), group.text("areaName"), group.text("areaColor"), group.text("areaIcon"), List(rows.length()) { row ->
                                rows.getJSONObject(row).let {
                                    ProjectRow(it.getString("id"), it.getString("title"), it.getString("status"), it.getString("statusLabel"), it.getBoolean("isFocused"),
                                        it.getBoolean("focusDisabled"), it.getInt("activeTaskCount"), it.text("nextActionTitle"),
                                        it.getBoolean("focusedWithoutNextAction"), it.optString("projectRevision"))
                                }
                            })
                        }
                    }
                }
            }, json.optJSONObject("moves")?.let { moves -> moves.keys().asSequence().associateWith { id ->
                moves.getJSONObject(id).let { it.getBoolean("up") to it.getBoolean("down") } } }.orEmpty(),
                json.optJSONObject("tagInventory")?.optJSONArray("values")?.let { values -> List(values.length()) { values.getString(it) } }.orEmpty(),
                json.optJSONObject("tagInventory")?.optBoolean("hasUntagged") == true)
        }
    }
}

sealed interface DetailItem

data class DetailSection(val id: String, val title: String, val count: Int, val muted: Boolean, val collapsible: Boolean = false,
                         val collapsed: Boolean = false, val flowLabel: String? = null, val sectionId: String? = null) : DetailItem
data class DetailTask(val row: TaskRow, val sequenceCue: String?) : DetailItem


data class ProjectDetail(val revision: String, val projectId: String, val readOnly: Boolean, val total: Int, val items: List<DetailItem>,
                         val metadata: JSONObject? = null, val gettingStarted: JSONObject? = null, val controls: JSONObject? = null,

                         val listFilters: JSONObject? = null) {

    fun append(window: JSONObject): ProjectDetail {
        val next = parse(window)
        check(next.revision == revision && next.projectId == projectId) { "Unexpected project window" }
        return next.copy(items = items + next.items, listFilters = listFilters ?: next.listFilters)
    }

    companion object {
        fun parse(json: JSONObject): ProjectDetail {
            check(json.getInt("version") == 1) { "Unsupported core contract" }
            val items = json.getJSONArray("items")
            return ProjectDetail(json.getString("revision"), json.getString("projectId"), json.getBoolean("readOnly"),
                json.getInt("total"), metadata = json.optJSONObject("metadata"), gettingStarted = json.optJSONObject("gettingStarted"),
                controls = json.optJSONObject("controls"),
                listFilters = json.optJSONObject("filters")?.let { filters -> JSONObject().put("filters", filters).put("chips", json.optJSONArray("chips") ?: JSONArray())
                    .put("filterButtonLabel", json.optString("filterButtonLabel")).put("empty", json.opt("empty") ?: JSONObject.NULL) },
                items = List(items.length()) { index ->
                    items.getJSONObject(index).let { item ->
                        if (item.getString("type") == "section") {
                            DetailSection(item.getString("id"), item.getString("title"), item.getInt("count"), item.getBoolean("muted"),
                                item.optBoolean("collapsible"), item.optBoolean("collapsed"), item.menuText("flowLabel"), item.menuText("sectionId"))
                        } else {
                            DetailTask(item.getJSONObject("row").taskRow(), if (item.isNull("sequenceCue")) null else item.getString("sequenceCue"))
                        }
                    }
                })
        }
    }
}


@Composable
fun ProjectsTab(model: InboxViewModel, modifier: Modifier) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.refreshProjects() }
    }

    ReadAgainAt(model.project?.takeIf { model.openProjectId != null }?.let { open -> clockReadAt(open.items.map { (it as? DetailTask)?.row }) }) {
        model.refreshProjects()
    }
    val listState = rememberSaveable(saver = LazyListState.Saver) { LazyListState() }
    if (model.openProjectId == null) ProjectList(model, listState, modifier) else ProjectDetailList(model, modifier)
}


@Composable
private fun SyntheticSectionHeading(entry: DetailSection, enabled: Boolean, toggle: (() -> Unit)?) {
    val c = LocalTheme.current.colors
    val open = !entry.collapsed
    val behavior = if (toggle == null) {
        Modifier.clearAndSetSemantics { text = AnnotatedString(listOfNotNull(entry.title, entry.flowLabel, entry.count.toString()).joinToString(" · ")); heading() }
    } else {
        Modifier.clickable(enabled = enabled, role = Role.Button, onClick = toggle)
            .semantics { stateDescription = t(if (open) "markdown.collapse" else "markdown.expand") }.testTag("project-completed-heading")
    }
    Row(Modifier.fillMaxWidth().then(behavior).padding(start = 6.dp, end = 6.dp, top = 10.dp, bottom = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (toggle != null) Icon(if (open) Lucide.ChevronDownPlain else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(15.dp))
            Text(entry.title.uppercase(), style = rnText(13, 700, letterSpacing = 0.6f), color = if (entry.muted) c.secondaryText else c.text,
                modifier = Modifier.weight(1f, fill = false))
            entry.flowLabel?.let { Text(it, style = rnText(11, 600), color = c.secondaryText) }
        }
        Text("${entry.count}", style = rnText(11, 600), color = c.secondaryText)
    }
}

@Composable
private fun ProjectSectionHeading(entry: DetailSection, enabled: Boolean, looksEnabled: Boolean, toggle: () -> Unit, add: (() -> Unit)?) {
    val colors = LocalTheme.current.colors
    val toggleLabel = t(if (entry.collapsed) "markdown.expand" else "markdown.collapse")
    val spoken = listOfNotNull(entry.title, entry.flowLabel, entry.count.toString()).joinToString(" · ")
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).heightIn(min = 48.dp)
            .clearAndSetSemantics {
                text = AnnotatedString(spoken)
                heading()
                role = Role.Button
                stateDescription = toggleLabel
                testTag = "project-section-heading-${entry.id}"
                if (enabled) onClick(label = toggleLabel) { toggle(); true } else disabled()
            }
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = toggleLabel, onClick = toggle),
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(if (entry.collapsed) Lucide.ChevronRight else Lucide.ChevronDownPlain, null,
                    tint = colors.secondaryText, modifier = Modifier.size(15.dp))
                Text(entry.title.uppercase(), style = rnText(13, 700, letterSpacing = 0.6f), color = if (entry.muted) colors.secondaryText else colors.text,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                entry.flowLabel?.let { Text(it, style = rnText(11, 600), color = colors.secondaryText) }
            }
            Text("${entry.count}", style = rnText(11, 600), color = colors.secondaryText)
        }
        if (add != null) {
            val addLabel = t("viewSections.addTask").replace("{section}", entry.title)
            IconButton(onClick = add, enabled = enabled, modifier = Modifier.size(48.dp)
                .semantics { contentDescription = addLabel }.testTag("project-section-add-${entry.id}")) {
                Icon(Lucide.PlusPlain, null, tint = if (looksEnabled) colors.tint else colors.secondaryText, modifier = Modifier.size(20.dp))
            }
        }
    }
}


private fun projectTagLabel(value: String) = when (value) {
    NO_PROJECT_TAGS -> t("projects.noTags")
    "" -> t("projects.emptyTag")
    else -> value
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProjectTagChips(model: InboxViewModel) {
    val c = LocalTheme.current.colors
    val shown = model.projects
    val options = listOf(ALL_PROJECT_TAGS to t("projects.allTags")) + shown?.tags.orEmpty().map { it to projectTagLabel(it) } +
        (if (shown?.hasUntagged == true) listOf(NO_PROJECT_TAGS to t("projects.noTags")) else emptyList())
    FlowRow(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((value, label) in options) {
            val on = model.projectTagFilter == value
            Box(Modifier.clip(CircleShape).background(if (on) c.tint else c.cardBg).rnBorder(1.dp, if (on) c.tint else c.border, CircleShape)
                .clearAndSetSemantics {
                    contentDescription = label; role = Role.Button; selected = on; testTag = "projects-tag-filter-option"
                    onClick { model.chooseProjectTag(value); true }
                }
                .clickable(role = Role.Button) { model.chooseProjectTag(value) }.padding(horizontal = 10.dp, vertical = 6.dp)) {
                Text(label, style = rnText(12, 600), color = if (on) c.onTint else c.text)
            }
        }
    }
}


@Composable
private fun ProjectList(model: InboxViewModel, listState: LazyListState, modifier: Modifier) = with(model) {
    val c = LocalTheme.current.colors
    Column(modifier) {
        Column(Modifier.fillMaxWidth().rnBorderBottom(c.border).padding(start = 16.dp, end = 16.dp, top = 16.dp).testTag("projects-list-controls")) {
            AddProjectField(model)
            val active = projectTagFilter != ALL_PROJECT_TAGS
            val heading = if (active) "${t("projects.tagFilter")}: ${projectTagLabel(projectTagFilter)}" else t("projects.tagFilter")
            val action = t(if (projectTagFilterOpen) "filters.hide" else "filters.show")
            Column(Modifier.fillMaxWidth().testTag("projects-tag-filter-section"),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(Modifier.weight(1f).heightIn(min = 44.dp)
                        .clearAndSetSemantics {
                            contentDescription = "$heading, $action"; role = Role.Button; selected = active; testTag = "projects-tag-filter-toggle"
                            onClick { toggleProjectTagFilter(); true }
                        }
                        .clickable(role = Role.Button, onClick = ::toggleProjectTagFilter),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(heading, style = rnText(12, 600), color = if (active) c.tint else c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f))
                        Text(action, style = rnText(12, 600), color = c.secondaryText, maxLines = 1, textAlign = TextAlign.End,
                            modifier = Modifier.widthIn(min = 48.dp))
                    }
                }
                if (projectTagFilterOpen) ProjectTagChips(model)
            }
        }
        if (projects != null) LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
            if (PROJECT_BUCKETS.all { (bucket, _) -> projects?.buckets?.get(bucket).isNullOrEmpty() }) item(key = "empty") {
                Text(t("projects.empty"), style = rnText(16, 400), color = c.secondaryText, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(48.dp))
            }
            var first = true
            for ((bucket, heading) in PROJECT_BUCKETS) {
                val groups = projects?.buckets?.get(bucket).orEmpty()
                if (groups.isEmpty()) continue
                val collapsible = bucket != "active"
                val open = !collapsible || (if (bucket == "deferred") projectsView.showDeferred else projectsView.showArchived)
                val ruled = !first
                first = false
                item(key = "bucket:$bucket") {
                    val toggleLabel = t(if (open) "markdown.collapse" else "markdown.expand")
                    val title = t(heading)

                    val expandable = if (collapsible) emptySet() else projects?.expandableIds.orEmpty()
                    Row(
                        Modifier.fillMaxWidth().then(if (collapsible) Modifier.padding(top = 6.dp) else Modifier).then(if (ruled) Modifier.rnBorderTop(c.border) else Modifier),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            Modifier.weight(1f)
                                .clearAndSetSemantics {
                                    text = AnnotatedString(title)
                                    heading()
                                    if (collapsible) onClick(label = toggleLabel) { toggle(bucket); true }
                                }
                                .then(if (collapsible) Modifier.clickable(onClickLabel = toggleLabel) { toggle(bucket) } else Modifier)
                                .padding(top = if (collapsible) 14.dp else 8.dp, bottom = if (collapsible) 10.dp else 8.dp, start = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(title.uppercase(), style = rnText(12, 700, letterSpacing = 0.4f), color = c.secondaryText, modifier = Modifier.weight(1f))
                            if (collapsible) Icon(if (open) Lucide.ChevronDown else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                        }
                        if (expandable.isNotEmpty()) {
                            Text(t(if (expandedProjects.containsAll(expandable)) "review.collapseEverything" else "review.expandEverything"),
                                style = rnText(12, 600), color = c.tint, maxLines = 1,
                                modifier = Modifier.heightIn(min = 44.dp).clickable(role = Role.Button, onClick = ::toggleAllProjectTasks)
                                    .padding(horizontal = 4.dp).wrapContentHeight().testTag("projects-expand-all"))
                        }
                    }
                }
                if (!open) continue
                for (group in groups) {

                    val areaKey = group.areaId ?: "no-area"
                    val folded = areaKey in projectsView.collapsedAreas[bucket].orEmpty()
                    item(key = "area:$bucket:${group.areaId}") { AreaHeader(group, folded) { toggleArea(bucket, areaKey) } }
                    if (!folded) for (row in group.projects) {
                        item(key = "project:${row.id}") {
                            val (up, down) = projects?.moves?.get(row.id) ?: (false to false)
                            ProjectRowItem(model, row, group.projects.map { it.id }, up, down, expandable = bucket == "active")
                        }
                        if (bucket == "active" && row.activeTaskCount > 0 && row.id in expandedProjects) item(key = "project-tasks:${row.id}") {
                            ProjectOpenTasks(model, projects?.openTasks?.get(row.id).orEmpty())
                        }
                    }
                }
            }
        }
    }
}


@Composable
private fun AreaHeader(group: ProjectGroup, folded: Boolean, toggle: () -> Unit) {
    val c = LocalTheme.current.colors
    val area = group.areaName ?: t("projects.noArea")
    val toggleLabel = t(if (folded) "markdown.expand" else "markdown.collapse")
    Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp)
            .clearAndSetSemantics {
                text = AnnotatedString(area)
                heading()
                onClick(label = toggleLabel) { toggle(); true }
            }
            .clickable(onClick = toggle).padding(top = 4.dp, bottom = 8.dp, start = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val icon = group.areaIcon
        val dot = LocalTheme.current.identityColorOrNull(group.areaColor)
        if (icon != null) Text(icon, style = rnText(14, 400, 18), color = c.secondaryText, modifier = Modifier.padding(end = 8.dp))
        else if (dot != null) Box(Modifier.padding(end = 8.dp).size(8.dp).clip(CircleShape).background(dot).rnBorder(1.dp, c.border, CircleShape))
        Text(area.uppercase(), style = rnText(12, 700, letterSpacing = 0.4f), color = c.secondaryText, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(end = 8.dp))
        Icon(if (folded) Lucide.ChevronRight else Lucide.ChevronDown, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AddProjectField(model: InboxViewModel) = with(model) {
    val c = LocalTheme.current.colors
    val areas = areaFilter?.areas.orEmpty()
    val chosen = projectAreaId ?: areaFilter?.soleArea ?: ""
    val retrying = failedAction?.kind == "createProject"
    val canAdd = writable && !busy && projectDraft.isNotBlank() &&
        (failedAction == null || failedAction == createProjectAction(chosen))
    val placeholder = t("projects.addPlaceholder")
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(8.dp)
            BasicTextField(
                value = projectDraft, onValueChange = model::editProjectDraft, singleLine = true,
                enabled = writable && !busy && !retrying, textStyle = rnText(16, 400).copy(color = c.text),
                cursorBrush = SolidColor(c.tint),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (canAdd) createProject(chosen) }),
                modifier = Modifier.weight(1f).semantics { contentDescription = placeholder },
                decorationBox = { field ->
                    Box(Modifier.clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape).padding(horizontal = 12.dp, vertical = 12.dp)) {
                        if (projectDraft.isEmpty()) Text(placeholder, style = rnText(16, 400), color = c.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        field()
                    }
                },
            )
            val add = t("projects.add")
            Box(
                Modifier.fade(if (canAdd) 1f else 0.5f).padding(start = 8.dp).size(46.dp).clip(RoundedCornerShape(8.dp)).background(c.tint)
                    .clickable(enabled = canAdd, role = Role.Button) { createProject(chosen) }
                    .semantics { contentDescription = add },
                contentAlignment = Alignment.Center,
            ) { Icon(Lucide.PlusMedium, null, tint = c.onTint, modifier = Modifier.size(22.dp)) }
        }
        if (projectDraft.isNotBlank() && areas.isNotEmpty()) {
            FlowRow(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AreaChip(t("projects.noArea"), chosen == "", !retrying) { chooseProjectArea("") }
                for (area in areas) AreaChip(area.label, chosen == area.id, !retrying) { chooseProjectArea(area.id) }
            }
        }
    }
}


@Composable
private fun AreaChip(label: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    Text(label, style = rnText(12, 600), color = if (selected) c.onTint else c.text,
        modifier = Modifier.clip(CircleShape).background(if (selected) c.tint else c.cardBg).rnBorder(1.dp, if (selected) c.tint else c.border, CircleShape)
            .selectable(selected = selected, enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp))
}


@Composable
private fun ProjectOpenTasks(model: InboxViewModel, tasks: List<ProjectOpenTask>) {
    val c = LocalTheme.current.colors
    Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, bottom = 6.dp)) {
        for (task in tasks) {
            val shown = model.showsBeside(task.id)
            Text(task.title, style = rnText(14, 400), color = c.secondaryText, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).clip(RoundedCornerShape(6.dp)).then(if (shown) Modifier.background(LocalTheme.current.tintWash).semantics { selected = true } else Modifier)
                    .clickable(enabled = model.writable && model.failedAction == null, role = Role.Button) { model.openEditor(task.id) }
                    .padding(horizontal = 8.dp).wrapContentHeight().testTag("project-open-task-${task.id}"))
        }
    }
}


@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ProjectRowItem(model: InboxViewModel, row: ProjectRow, order: List<String>, canMoveUp: Boolean, canMoveDown: Boolean, expandable: Boolean) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    val count = "${row.activeTaskCount} ${t("common.tasks")}"
    val view = LocalView.current

    val moves = listOfNotNull("up".takeIf { canMoveUp }?.let { it to t("projects.moveUp") }, "down".takeIf { canMoveDown }?.let { it to t("projects.moveDown") })
    val canAct = writable && !busy && failedAction == null
    var moveMenu by remember { mutableStateOf(false) }
    val move = { direction: String -> moveMenu = false; projectDetails.move(row.id, direction, order) }
    val movable = row.status != "archived"
    val areaLabel = t("projects.areaLabel")
    if (moveMenu) ThemedAlert(row.title, null, moves.map { (direction, label) -> AlertButton(label, "default") { move(direction) } } +
        AlertButton(t("common.cancel"), "cancel") { moveMenu = false }) { moveMenu = false }
    Row(
        Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(RoundedCornerShape(8.dp)).background(c.cardBg)
            .heightIn(min = 52.dp).padding(start = 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)
            .combinedClickable(enabled = canAct, role = Role.Button, onLongClick = if (moves.isEmpty()) null else ({
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK); moveMenu = true
            })) { keepProjectReturn(null); openProject(row.id) }
            .semantics { customActions = moves.map { (direction, label) -> CustomAccessibilityAction(label) { if (canAct) move(direction); canAct } } +
                listOfNotNull(CustomAccessibilityAction(areaLabel) { if (canAct) openAreaMove(row.id); canAct }.takeIf { movable }) }
            .testTag("project-row-open-${row.id}")) {
            Text(row.title, style = rnText(16, 500), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(bottom = 4.dp))
            if (row.nextActionTitle != null) {
                Text("↳ ${row.nextActionTitle}", style = rnText(12, 400), color = c.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis)
            } else if (row.focusedWithoutNextAction) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Lucide.TriangleAlert, null, tint = theme.attention, modifier = Modifier.size(12.dp))
                    Text(t("projects.noNextAction"), style = rnText(12, 400), color = theme.attention, modifier = Modifier.padding(start = 4.dp))
                }
            } else {
                val color = when (row.status) {
                    "active" -> c.tint
                    "waiting" -> theme.projectWaiting
                    "someday" -> theme.projectSomeday
                    else -> c.secondaryText
                }
                Text(row.statusLabel, style = rnText(12, 400), color = color)
            }
        }
        if (movable) {
            val more = "${t("common.more")}: ${row.title}"
            Box(Modifier.size(44.dp).clickable(enabled = canAct, role = Role.Button) { openProjectMenu(row.id) }
                .semantics { contentDescription = more }.testTag("project-row-menu-${row.id}"), contentAlignment = Alignment.Center) {
                Icon(Lucide.MoreHorizontal, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
            }
        }
        if (expandable && row.activeTaskCount > 0) {
            val expanded = row.id in expandedProjects
            val toggleLabel = t(if (expanded) "markdown.collapse" else "markdown.expand")
            Row(Modifier.padding(start = 4.dp).heightIn(min = 44.dp).clip(RoundedCornerShape(6.dp))
                .clickable(onClickLabel = toggleLabel, role = Role.Button) { toggleProjectTasks(row.id) }
                .semantics { contentDescription = count; stateDescription = toggleLabel }
                .padding(horizontal = 4.dp).testTag("project-row-tasks-${row.id}"), verticalAlignment = Alignment.CenterVertically) {
                Text("${row.activeTaskCount}", style = rnText(12, 600, 16), color = c.secondaryText, textAlign = TextAlign.End, modifier = Modifier.widthIn(min = 16.dp))
                Icon(if (expanded) Lucide.ChevronDown else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
            }
        } else {
            Text("${row.activeTaskCount}", style = rnText(12, 600, 16), color = c.secondaryText, textAlign = TextAlign.End,
                modifier = Modifier.padding(start = 8.dp).widthIn(min = 20.dp).semantics { contentDescription = count })
        }
        val disabled = row.focusDisabled && !row.isFocused
        val enabled = !disabled && writable && !busy && (failedAction == null || failedAction == projectFocusAction(row.id, !row.isFocused, row.projectRevision))
        val label = t(if (row.isFocused) "projects.removeFromFocus" else "projects.addToFocus")
        FocusStar(row.isFocused, disabled, 18, Modifier.padding(end = 4.dp).size(44.dp)
            .clickable(enabled = enabled, role = Role.Button) {
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                setProjectFocus(row.id, !row.isFocused, row.projectRevision)
            }
            .semantics { contentDescription = label; selected = row.isFocused; if (disabled) disabled() })
    }
}


@Composable
fun ProjectListOverlays(model: InboxViewModel) = with(model) {
    projectMenu?.let { id ->
        val found = projects?.row(id)
        if (found == null) { LaunchedEffect(id) { openProjectMenu(null) }; return@let }
        val (row, group) = found
        val (up, down) = projects?.moves?.get(id) ?: (false to false)
        val order = group.projects.map { it.id }
        val enabled = writable && !busy && failedAction == null
        PickerCard(row.title, { openProjectMenu(null) }, "project-row-menu-sheet") {
            if (up) AreaRow(t("projects.moveUp"), null, enabled = enabled, tag = "project-menu-move-up") { openProjectMenu(null); projectDetails.move(id, "up", order) }
            if (down) AreaRow(t("projects.moveDown"), null, enabled = enabled, tag = "project-menu-move-down") { openProjectMenu(null); projectDetails.move(id, "down", order) }
            if (row.status != "archived") AreaRow(t("projects.areaLabel"), null, enabled = enabled, tag = "project-menu-area") { openAreaMove(id) }
        }
    }
    areaMove?.let { (projectId, options) ->
        val enabled = writable && !busy && failedAction == null
        PickerCard(t("projects.areaLabel"), ::closeAreaMove, "project-area-move-sheet") {
            AreaRow(t("areas.new"), null, muted = true, enabled = enabled, tag = "project-area-move-new") { openNewArea(projectId) }
            AreaRow(options.getString("noAreaLabel"), null, enabled = enabled, tag = "project-area-move-none") { moveToArea(null) }
            Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                for (area in options.menuObjects("areas")) AreaRow(area.getString("label"), area, enabled = enabled, tag = "project-area-picker-${area.getString("id")}") { moveToArea(area) }
            }
        }
    }
}


@Composable
private fun ProjectDetailList(model: InboxViewModel, modifier: Modifier) = with(model) {

    BackHandler(enabled = failedAction == null) { backFromProject() }
    val c = LocalTheme.current.colors
    val detail = project
    val projectId = detail?.projectId
    val completable = detail?.readOnly == false
    val bulkParams = detail?.takeIf { !it.readOnly && it.projectId == openProjectId }?.let { shown ->
        JSONObject().put("projectId", shown.projectId).put("showCompleted", shown.controls?.optBoolean("showCompleted") == true)
            .put("completedCollapsed", shown.controls?.optBoolean("completedCollapsed") == true)
            .put("collapsedSectionIds", shown.controls?.optJSONArray("collapsedSectionIds"))
            .put("filters", shown.listFilters?.optJSONObject("filters")?.optJSONObject("state") ?: JSONObject()).put("filterSheetOpen", false)
    }
    val selection = menu.projectBulkView?.takeIf { menu.projectBulk != null }
    BackHandler(enabled = menu.projectBulk != null && failedAction == null) { if (menu.dialog != null) menu.backInDialog() else menu.endBulk("project") }
    LaunchedEffect(openProjectId) { projectDetails.follow(openProjectId) }
    LaunchedEffect(bulkParams?.toString(), detail?.revision) { menu.followProjectBulk(bulkParams) }
    LaunchedEffect(projectDetails.reorderMode) { if (projectDetails.reorderMode) menu.endBulk("project") }
    DisposableEffect(Unit) {
        menu.projectShown = true
        onDispose { menu.projectShown = false; projectDetails.closeOverlays() }
    }
    Column(modifier.navigationBarsPadding()) {


        Row(Modifier.fillMaxWidth().heightIn(min = 64.3.dp).background(c.cardBg).bottomBorder(c.border).padding(start = 12.dp, end = 11.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val back = t("common.back")
            IconButton(onClick = model::backFromProject, enabled = failedAction == null, modifier = Modifier.semantics { contentDescription = back }) {
                Icon(Lucide.ChevronLeft, null, tint = c.tint, modifier = Modifier.size(24.dp))
            }
            ProjectTitleField(model, projects?.title(openProjectId.orEmpty()).orEmpty(), detail?.readOnly != false, Modifier.weight(1f).padding(start = 8.dp))

            val actionsLabel = t("projects.actionsLabel")
            val actionsShape = RoundedCornerShape(10.dp)
            val actionsPress = remember { MutableInteractionSource() }
            Box(Modifier.padding(start = 3.dp).size(48.dp)
                .clickable(actionsPress, null, enabled = writable && detail != null && failedAction == null, role = Role.Button) { projectDetails.openActions() }
                .semantics { contentDescription = actionsLabel }.testTag("project-actions-menu-button"), contentAlignment = Alignment.Center) {
                Box(Modifier.size(38.dp).clip(actionsShape).background(c.filterBg).rnBorder(1.dp, c.border, actionsShape).indication(actionsPress, LocalIndication.current),
                    contentAlignment = Alignment.Center) {
                    Icon(Ionicons.EllipsisHorizontal, null, tint = c.secondaryText, modifier = Modifier.size(20.dp))
                }
            }
        }


        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).background(c.cardBg).rnBorderBottom(c.border).padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {

            detail?.listFilters?.let { view ->
                if (view.getJSONObject("filters").optInt("activeCount") > 0) {
                    val label = view.getString("filterButtonLabel")
                    val chipShape = RoundedCornerShape(12.dp)
                    Row(Modifier.heightIn(min = 44.dp).clip(chipShape).background(c.tint.copy(alpha = 0x20 / 255f)).rnBorder(1.dp, c.tint, chipShape)
                        .clickable(enabled = writable && failedAction == null, role = Role.Button) { projectDetails.openFilters() }
                        .semantics { contentDescription = label; selected = true }.testTag("project-task-filter-button").padding(horizontal = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Ionicons.FilterOutline, null, tint = c.tint, modifier = Modifier.size(18.dp))
                        Text(label, style = rnText(13, 700), color = c.tint)
                    }
                }
            }

            LaunchedEffect(openProjectId) { projectDetails.readSort() }
            val optionsLabel = t("taskEdit.moreOptions")
            val active = projectShowCompleted || projectDetails.customSort || projectDetails.reorderMode
            val optionsShape = RoundedCornerShape(12.dp)
            Box(Modifier.size(44.dp).clip(optionsShape).background(if (active) c.tint.copy(alpha = 0x20 / 255f) else c.filterBg)
                .rnBorder(1.dp, if (active) c.tint else c.border, optionsShape)
                .clickable(enabled = writable && detail != null && failedAction == null, role = Role.Button) { projectDetails.openViewOptions() }
                .semantics { contentDescription = optionsLabel; selected = active }.testTag("project-task-view-options-button"), contentAlignment = Alignment.Center) {
                Icon(Lucide.Settings2, null, tint = if (active) c.tint else c.secondaryText, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.weight(1f))
            if (detail?.readOnly == false) {
                val theme = LocalTheme.current
                val addLabel = t("nav.addTask")
                val addShape = RoundedCornerShape(14.dp)
                Box(Modifier.size(width = 56.dp, height = 44.dp).clip(addShape).background(theme.filledBg).rnBorder(1.dp, theme.filledBg, addShape)
                    .clickable(enabled = writable && failedAction == null, role = Role.Button) { openProjectId?.let { openProjectCapture(it) } }
                    .semantics { contentDescription = addLabel }.testTag("project-add-task-button"), contentAlignment = Alignment.Center) {
                    Icon(SettingsIonicons.Add, null, tint = theme.filledText, modifier = Modifier.size(24.dp))
                }
            }
        }


        val listState = rememberSaveable(openProjectId, saver = LazyListState.Saver) { LazyListState() }
        val gettingStarted = detail?.gettingStarted != null
        LaunchedEffect(openProjectId, gettingStarted) { if (gettingStarted && listState.firstVisibleItemIndex <= 1) listState.scrollToItem(0) }

        LaunchedEffect(openProjectId, projectDetails.calendarReveal, detail) {
            val shown = detail?.takeIf { projectDetails.calendarReveal && it.projectId == openProjectId } ?: return@LaunchedEffect
            listState.scrollToItem(projectDetails.calendarReferenceIndex(shown, shown.metadata ?: return@LaunchedEffect))
            projectDetails.calendarReveal = false
        }

        var scrolledTo by remember(openProjectId) { mutableStateOf<String?>(null) }
        LaunchedEffect(highlightTaskId, detail) {
            val id = highlightTaskId ?: return@LaunchedEffect
            val items = detail?.items ?: return@LaunchedEffect
            val entry = items.indexOfFirst { it is DetailTask && it.row.id == id }
            if (entry < 0 || scrolledTo == id || !isHighlighted(id)) return@LaunchedEffect
            scrolledTo = id

            val after = items.size - entry + (if (items.size < detail.total) 1 else 0)
            listState.animateScrollToItem(maxOf(0, listState.layoutInfo.totalItemsCount - after))
        }

        LaunchedEffect(listState) {
            snapshotFlow { listState.layoutInfo.let { info -> firstViewedTask(info.visibleItemsInfo.map { Triple(it.key, it.offset, it.size) },
                info.viewportStartOffset, info.viewportEndOffset) } }.collect { if (!projectDetails.reorderMode) projectDetails.viewedTaskId = it }
        }

        if (selection != null && !projectDetails.reorderMode) {
            val reorder = { menu.endBulk("project"); projectDetails.toggleReorder() }
            BulkBar(model, selection, reorder.takeIf { detail?.controls?.optBoolean("hasReorderTargets") == true && !projectDetails.customSort })
        }

        if (projectDetails.reorderMode) {


            LaunchedEffect(detail) { projectDetails.readOrder() }
            LazyColumn(Modifier.fillMaxWidth().background(c.bg), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp), userScrollEnabled = false) {
                openProjectId?.let { id -> projectDetailsItems(model, id, detail) }
            }
            ProjectReorderList(model, Modifier.weight(1f))
            return@Column
        }

        PullToSync(model, Modifier.weight(1f).background(c.bg).imePadding()) {
            LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(12.dp)) {

                openProjectId?.let { id -> projectDetailsItems(model, id, detail) }
                for (entry in detail?.items.orEmpty()) when (entry) {
                    is DetailSection -> item(key = "section:${entry.id}") {
                        val enabled = !busy && failedAction == null
                        when {
                            entry.sectionId != null -> ProjectSectionHeading(entry, enabled, looksEnabled = failedAction == null, toggle = { toggleProjectSection(entry.sectionId) },
                                add = if (writable && completable && projectId != null && projectId == openProjectId) {
                                    { openProjectCapture(projectId, entry.sectionId) }
                                } else null)
                            entry.collapsible -> SyntheticSectionHeading(entry, enabled, toggle = model::toggleProjectCompleted)
                            else -> SyntheticSectionHeading(entry, enabled, toggle = null)
                        }
                    }
                    is DetailTask -> item(key = "task:${entry.row.id}") {
                        TaskRowItem(model, entry.row, status = RowStatus.Icon, completable = completable,
                            available = entry.sequenceCue == "available",
                            actions = menu.projectBulkRow(entry.row, bulkParams, readOnly = !completable))
                    }
                }

                detail?.listFilters?.optJSONObject("empty")?.takeIf { detail.items.none { it is DetailTask } }?.let { empty ->
                    item(key = "empty") {
                        val clear = empty.optJSONObject("action")?.optJSONObject("filterEdit")
                        EmptyState(empty.getString("message"), empty.optString("hint").ifEmpty { null }, empty.menuText("actionLabel")) {
                            clear?.let(projectDetails::filterEdit)
                        }
                    }
                }
                if (detail != null && detail.items.size < detail.total) item(key = "more") {
                    Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                        PillButton(t("common.more"), onClick = model::loadMoreProject, enabled = writable && !busy && failedAction == null,
                            looksEnabled = writable && failedAction == null)
                    }
                }
            }
        }
    }
}


internal fun firstViewedTask(items: List<Triple<Any, Int, Int>>, viewportStart: Int, viewportEnd: Int): String? =
    items.firstOrNull { (key, offset, size) ->
        (key as? String)?.startsWith("task:") == true && size > 0
            && (minOf(offset + size, viewportEnd) - maxOf(offset, viewportStart)) * 10 >= size
    }?.let { (key) -> (key as String).removePrefix("task:") }
