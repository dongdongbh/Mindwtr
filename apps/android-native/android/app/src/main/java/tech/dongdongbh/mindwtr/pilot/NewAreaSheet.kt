package tech.dongdongbh.mindwtr.pilot

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import org.json.JSONObject


@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NewAreaSheet(model: InboxViewModel, sheet: JSONObject) = with(model) {
    val c = LocalTheme.current.colors
    LaunchedEffect(projects, busy) { if (!busy) readNewArea() }
    BackHandler(onBack = ::closeNewArea)

    val enabled = sheet.has("newArea") && writable && !busy && failedAction == null
    val draft = newAreaDraft
    val colors = sheet.optJSONArray("colors")?.let { list -> List(list.length()) { list.getString(it) } }.orEmpty()
    val danger = Color(0xFFEF4444)
    Box(Modifier.fillMaxSize().background(LocalTheme.current.pickerScrim).pointerInput(Unit) { detectTapGestures { closeNewArea() } }
        .imePadding().padding(20.dp).semantics { testTagsAsResourceId = true }, contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.widthIn(min = 280.dp, max = 360.dp).clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
            .pointerInput(Unit) { detectTapGestures { } }.padding(16.dp).verticalScroll(rememberScrollState()).testTag("project-area-new-sheet")) {
            Text(t("areas.new"), style = rnText(16, 700), color = c.text, modifier = Modifier.padding(bottom = 12.dp).semantics { heading() })
            val inputShape = RoundedCornerShape(10.dp)
            val placeholder = t("projects.areaLabel")
            BasicTextField(draft.name, ::editNewAreaName, singleLine = true, enabled = enabled, textStyle = rnText(16, 400).copy(color = c.text), cursorBrush = SolidColor(c.tint),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = placeholder }.testTag("project-area-new-name"),
                decorationBox = { field ->
                    Box(Modifier.clip(inputShape).background(c.inputBg).rnBorder(1.dp, c.border, inputShape).padding(horizontal = 12.dp, vertical = 10.dp)) {
                        if (draft.name.isEmpty()) Text(placeholder, style = rnText(16, 400), color = c.secondaryText)
                        field()
                    }
                })
            draft.check?.takeIf { it.optBoolean("nameTaken") }?.menuText("message")?.let {
                Text(it, style = rnText(12, 400), color = danger, modifier = Modifier.padding(top = 8.dp))
            }
            val chosen = draft.color ?: colors.firstOrNull()
            FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (color in colors) {
                    val label = "${t("projects.color")}: $color"
                    Box(Modifier.size(32.dp).clip(CircleShape).background(coreColorOrNull(color) ?: c.tint)
                        .rnBorder(2.dp, if (chosen == color) Color.Black else Color.Transparent, CircleShape)
                        .clickable(enabled = enabled, role = Role.Button) { pickNewAreaColor(color) }
                        .semantics { contentDescription = label; selected = chosen == color }.testTag("project-area-new-color-$color"))
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) {
                SheetButton(t("common.cancel"), c.secondaryText, true, "project-area-cancel", onClick = ::closeNewArea)
                SheetButton(t("common.save"), c.tint, enabled && draft.canSave, "project-area-save", onClick = ::addArea)
            }
        }
    }
}


@Composable
private fun SheetButton(text: String, color: Color, on: Boolean, tag: String, onClick: () -> Unit) =
    Box(Modifier.heightIn(min = 44.dp).widthIn(min = 44.dp).fade(if (on) 1f else 0.5f).clip(RoundedCornerShape(10.dp))
        .clickable(enabled = on, role = Role.Button, onClick = onClick).semantics { contentDescription = text }.testTag(tag).padding(horizontal = 10.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center) {
        Text(text, style = rnText(14, 700), color = color)
    }
