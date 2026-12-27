package tech.dongdongbh.mindwtr.pilot

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import org.json.JSONObject


internal fun focusRowEmphasized(sectionKey: String, isFocusedToday: Boolean): Boolean =
    sectionKey != "focus" && isFocusedToday

data class FocusSection(val key: String, val title: String, val total: Int, val rows: List<TaskRow>,
                        val rowTotal: Int = total, val groups: List<JSONObject> = emptyList(),
                        val countLabel: String = total.toString(), val hiddenByAreaLabel: String? = null, val keepsOpen: Boolean = false)

data class ReviewProject(val id: String, val title: String, val status: String, val color: String?, val reviewDate: String?)


data class FocusView(val revision: String, val dateLabel: String, val sections: List<FocusSection>, val reviewProjects: List<ReviewProject>,
                     val controls: JSONObject? = null) {
    val state: JSONObject get() = controls?.optJSONObject("state") ?: JSONObject()

    fun section(key: String) = sections.firstOrNull { it.key == key }

    fun shown(state: FocusViewState): Map<String, Boolean> =
        sections.associate { it.key to state.shows(it.key, it.keepsOpen) } + ("reviewProjects" to state.isOpen("reviewProjects"))


    fun sameShown(other: FocusView): Boolean = dateLabel == other.dateLabel && reviewProjects == other.reviewProjects
        && controls?.toString() == other.controls?.toString() && sections.size == other.sections.size
        && sections.zip(other.sections).all { (mine, theirs) ->
            mine.copy(groups = emptyList()) == theirs.copy(groups = emptyList()) && mine.groups.map { it.toString() } == theirs.groups.map { it.toString() }
        }


    fun append(window: JSONObject): FocusView {
        check(window.getInt("version") == 1 && window.getString("revision") == revision) { "Unexpected Focus window" }
        val key = window.getString("key")
        return copy(sections = sections.map { section ->
            if (section.key == key) section.copy(total = window.getInt("total"), rows = section.rows + window.taskRows(),
                rowTotal = window.optInt("rowTotal", window.getInt("total")), groups = section.groups + window.menuObjects("groups")) else section
        })
    }

    companion object {
        fun parse(json: JSONObject): FocusView {
            check(json.getInt("version") == 1) { "Unsupported core contract" }
            val items = json.getJSONArray("sections")
            val review = json.getJSONArray("reviewProjects")
            return FocusView(json.getString("revision"), json.getString("dateLabel"), List(items.length()) { index ->
                items.getJSONObject(index).let {
                    FocusSection(it.getString("key"), it.getString("title"), it.getInt("total"), it.taskRows(),
                        it.optInt("rowTotal", it.getInt("total")), it.menuObjects("groups"),
                        it.optString("countLabel", it.getInt("total").toString()),
                        if (it.isNull("hiddenByAreaLabel")) null else it.getString("hiddenByAreaLabel"), it.optBoolean("keepsOpen", false))
                }
            }, List(review.length()) { index ->
                review.getJSONObject(index).let {
                    ReviewProject(it.getString("id"), it.getString("title"), it.getString("status"),
                        if (it.isNull("color")) null else it.getString("color"), if (it.isNull("reviewDateLabel")) null else it.getString("reviewDateLabel"))
                }
            }, json.optJSONObject("controls"))
        }
    }
}


@Composable
fun FocusList(model: InboxViewModel, modifier: Modifier) {


    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                model.refreshFocus()
                delay(60_000)
            }
        }
    }
    var rowMenu by remember { mutableStateOf<FocusRowMenu?>(null) }
    var rowMenus by remember { mutableStateOf<FocusRowMenus?>(null) }
    val menuIds = remember(model.focus) { focusMenuIds(model.focus) }
    LaunchedEffect(menuIds, model.busy, model.failedAction) {
        if (!model.busy && model.failedAction == null) model.readFocusRowMenus(menuIds) { rowMenus = it }
    }
    with(model) {
        val c = LocalTheme.current.colors
        val more = t("common.more")
        val controls = focus?.controls

        val reorder = controls?.optJSONObject("reorder")?.takeIf { menu.focusControls.reordering }
        BackHandler(enabled = failedAction == null && reorder != null && menu.focusControls.dialog == null) { menu.focusControls.reorder(false) }
        if (reorder != null) return FocusReorder(model, reorder, modifier)
        val taskOrder = controls?.optJSONObject("taskOrder")
        if (taskOrder != null && menu.focusControls.reordering) return TaskOrderScreen(model, menu.focusControls.taskOrderSource, focus, modifier) { menu.focusControls.reorder(false) }

        PullToSync(model, modifier) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                val view = focus
                val sections = view?.sections.orEmpty()
                val reviewCount = view?.reviewProjects?.size ?: 0
                val shown = sections.count { it.total > 0 }

                val others = sections.count { it.total > 0 && it.key != "focus" } + (if (reviewCount > 0) 1 else 0)
                val othersOpen = !focusView.focusOnly
                val openSections = view?.shown(focusView).orEmpty()

                val pomodoro = pomodoro.panel.pomodoroShown() != null
                if (view != null && pomodoro) item(key = "pomodoro") { Box(Modifier.padding(top = 6.dp)) { PomodoroCard(model) } }
                if (view != null) item(key = "date") {

                    Row(Modifier.fillMaxWidth().padding(top = if (pomodoro) 0.dp else 6.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {

                        Text(view.dateLabel.uppercase(), style = rnText(12, 600, letterSpacing = 0.6f), color = c.secondaryText,
                            modifier = Modifier.weight(1f).align(Alignment.Top).padding(end = 4.dp))
                        view.controls?.let { FocusHeaderButtons(model, it) }
                        val label = t(if (othersOpen) "agenda.collapseOtherSections" else "agenda.expandOtherSections")
                        Box(Modifier.size(44.dp).clip(CircleShape).fade(if (others > 0) 1f else 0.4f)
                            .clickable(enabled = others > 0, role = Role.Button) { toggleFocusOnly() }
                            .semantics { contentDescription = label; selected = !othersOpen }, contentAlignment = Alignment.Center) {
                            Icon(if (othersOpen) Lucide.ChevronsUp else Lucide.ChevronsDown, null,
                                tint = if (othersOpen) c.secondaryText else c.tint, modifier = Modifier.size(20.dp))
                        }
                    }
                }

                view?.controls?.let { item(key = "controls") { FocusFilterRows(model, it) } }

                if (view != null && shown == 0 && reviewCount == 0) item(key = "empty") {
                    val empty = view.controls?.optJSONObject("empty")
                    Column(Modifier.fillMaxWidth().padding(vertical = 40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(empty?.getString("title") ?: t("agenda.allClear"), style = rnText(16, 700), color = c.text, textAlign = TextAlign.Center)
                        Text(empty?.getString("subtitle") ?: t("agenda.noTasks"), style = rnText(12, 600), color = c.secondaryText, textAlign = TextAlign.Center,
                            modifier = Modifier.padding(top = 4.dp))
                    }
                }
                var first = true
                for (section in focus?.sections.orEmpty()) {
                    if (section.total == 0) continue
                    val open = focusView.shows(section.key, section.keepsOpen)

                    val reorderable = if (taskOrder != null) taskOrder.takeIf { first } else controls?.optJSONObject("reorder")?.takeIf { section.key == "focus" }
                    val top = if (first) 8.dp else 18.dp
                    item(key = "title:${section.key}") {

                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FocusSectionTitle(section.title, section.total, open, section.countLabel, Modifier.padding(top = top, bottom = 10.dp)) {
                                toggleFocusSection(section.key, openSections)
                            }
                            reorderable?.let { ReorderToggle(model, it.getString("label"), it.getString("screenHint")) { menu.focusControls.reorder(true) } }
                        }
                    }
                    section.hiddenByAreaLabel?.let { label ->
                        item(key = "area-hidden:${section.key}") {
                            Text(label, style = rnText(12, 400), color = c.secondaryText,
                                modifier = Modifier.padding(start = 4.dp, bottom = 10.dp))
                        }
                    }
                    first = false
                    if (!open) continue


                    var group: String? = null
                    var nextHeading = 0
                    fun headingsTo(index: Int) {
                        while (nextHeading < section.groups.size && section.groups[nextHeading].getInt("start") <= index) {
                            val shown = section.groups[nextHeading++]
                            group = shown.getString("id")
                            item(key = "group:${section.key}:${shown.getString("id")}") { FocusGroupHeading(shown) { toggleFocusGroup(shown) } }
                        }
                    }
                    section.rows.forEachIndexed { index, task ->
                        headingsTo(index)
                        val grouped = group != null

                        item(key = "${section.key}:${group}:${task.id}") {
                            Box(Modifier.padding(bottom = 8.dp)) { GroupedRow(grouped) {
                                TaskRowItem(model, task, status = if (section.key == "reviewDue") RowStatus.Icon else RowStatus.Hidden,
                                    star = RowStar.Shown, starBlocked = task.focusBlockedLabel, focusHighlight = focusRowEmphasized(section.key, task.isFocusedToday),
                                    details = focusView.showDetails, actions = focusRowActions(rowMenus, task, section.key == "reviewDue") { rowMenu = it })
                            } }
                        }
                    }

                    headingsTo(section.rows.size)
                    if (section.rows.size < section.rowTotal) item(key = "more:${section.key}") {
                        Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                            PillButton(more, onClick = { loadMoreFocus(section.key) }, enabled = writable && !busy && failedAction == null,
                                description = "$more ${section.title}")
                        }
                    }
                }
                if (reviewCount > 0) {
                    val open = focusView.isOpen("reviewProjects")
                    val top = if (first) 8.dp else 18.dp
                    item(key = "title:reviewProjects") {
                        Row(Modifier.fillMaxWidth().padding(top = top, bottom = 10.dp)) {
                            FocusSectionTitle(t("agenda.reviewDueProjects"), reviewCount, open) { toggleFocusSection("reviewProjects", openSections) }
                        }
                    }
                    if (open) for (project in view!!.reviewProjects) item(key = "review:${project.id}") { ReviewProjectCard(model, project) }
                }
            }
        }
        rowMenu?.let { open -> FocusRowMenuDialog(model, open) { next -> rowMenu = next } }
    }
}


@Composable
private fun RowScope.FocusSectionTitle(title: String, count: Int, open: Boolean, countLabel: String = count.toString(), margin: Modifier = Modifier,
                                       onToggle: () -> Unit) {
    val c = LocalTheme.current.colors
    val state = t(if (open) "markdown.collapse" else "markdown.expand")
    val spoken = "$title · $countLabel"
    Row(
        Modifier.weight(1f).then(margin)
            .clearAndSetSemantics {
                text = AnnotatedString(spoken); heading()
                onClick(label = state) { onToggle(); true }
            }
            .clickable(onClick = onToggle).padding(start = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(if (open) "▾" else "▸", style = rnText(12, 400), color = c.secondaryText, textAlign = TextAlign.Center, modifier = Modifier.width(14.dp))
        Text(title.uppercase(), style = rnText(12, 700, letterSpacing = 1f), color = c.secondaryText, maxLines = 2,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 10.dp).weight(1f, fill = false))
        Text("($countLabel)", style = rnText(12, 600), color = c.secondaryText, modifier = Modifier.padding(start = 10.dp))
    }
}


@Composable
private fun ReviewProjectCard(model: InboxViewModel, project: ReviewProject) = with(model) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(14.dp)
    val label = "${t("common.open")} ${project.title}"
    Row(
        Modifier.padding(bottom = 8.dp).fillMaxWidth().heightIn(min = 72.dp).clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
            .clickable(enabled = writable && !busy && failedAction == null, role = Role.Button) { menu.openProjects(project.id) }
            .clearAndSetSemantics { contentDescription = label }
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val tile = RoundedCornerShape(10.dp)
        Box(Modifier.size(36.dp).clip(tile).background(c.filterBg).rnBorder(1.dp, LocalTheme.current.identityColorOrNull(project.color) ?: c.border, tile),
            contentAlignment = Alignment.Center) {
            Icon(Lucide.Folder, null, tint = c.text, modifier = Modifier.size(18.dp))
        }
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(project.title, style = rnText(16, 700), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(t("status.${project.status}"), style = rnText(12, 600), color = c.secondaryText, modifier = Modifier.padding(top = 2.dp))
        }
        project.reviewDate?.let { Text(it, style = rnText(12, 700), color = c.secondaryText, modifier = Modifier.padding(start = 12.dp)) }
    }
}
