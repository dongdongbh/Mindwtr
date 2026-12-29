package tech.dongdongbh.mindwtr.pilot

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp


@Composable
fun WaitingList(model: InboxViewModel) = with(model.menu) {
    val shown = page ?: return
    val view = shown.view
    val theme = LocalTheme.current
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
        item(key = "stats") { StatBar(view.getJSONArray("stats"), theme.waitingStat) }
        item(key = "people") { PersonFilter(model, shown) }
        item(key = "deferred") { Box(Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp)) { DeferredProjects(model, shown) } }
        val empty = view.optJSONObject("empty")
        if (shown.items.isEmpty() && empty != null) item(key = "empty") {
            IconEmptyState(Lucide.CirclePauseThin, empty.getString("title"), empty.getString("hint"))
        }
        items(shown.items, key = { it.key }) { item ->
            Box(Modifier.padding(horizontal = 16.dp)) { item.row?.let { TaskRowItem(model, it, status = RowStatus.Icon, details = true, actions = bulkRow(it)) } }
        }
        if (shown.items.size < shown.total) item(key = "more") { MoreRow(model) }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PersonFilter(model: InboxViewModel, shown: MenuPage) = with(model.menu) {
    val c = LocalTheme.current.colors
    val view = shown.view
    Column(Modifier.fillMaxWidth().background(c.cardBg).rnBorderBottom(c.border).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(view.getString("filterLabel"), style = rnText(12, 600), color = c.secondaryText)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            val all = view.getJSONObject("all")
            PersonChip(all.getString("label"), all.getBoolean("selected"), idle) { person("") }
            for (entry in shown.collection("people")) {
                PersonChip(entry.getString("label"), entry.getBoolean("selected"), idle) { person(entry.getString("person")) }
            }
            if (shown.collection("people").size < shown.collectionTotal("people")) MoreChip(idle) { loadCollection("people") }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(8.dp)
            view.optJSONObject("personPage")?.let { link ->
                Row(Modifier.heightIn(min = 44.dp).clip(shape).background(c.filterBg).rnBorder(1.dp, c.border, shape)
                    .clickable(enabled = idle, role = Role.Button) { openPerson(link.getString("person")) }.testTag("waiting-person-page")
                    .padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(link.getString("label"), style = rnText(13, 600), color = c.tint, modifier = Modifier.weight(1f, fill = false))
                    Icon(Lucide.ChevronRight, null, tint = c.tint, modifier = Modifier.size(16.dp))
                }
            }
            view.menuText("clearLabel")?.let { clear ->
                Text(clear, style = rnText(12, 600), color = c.text, modifier = Modifier.clip(shape).background(c.filterBg).rnBorder(1.dp, c.border, shape)
                    .clickable(enabled = idle, role = Role.Button) { person("") }.padding(horizontal = 8.dp, vertical = 4.dp))
            }
        }
    }
}

@Composable
private fun PersonChip(label: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    Text(label, style = rnText(12, 600), color = if (selected) c.onTint else c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.widthIn(max = 180.dp).clip(CircleShape).background(if (selected) c.tint else c.filterBg).rnBorder(1.dp, c.border, CircleShape)
            .semantics { contentDescription = label }.selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 6.dp))
}
