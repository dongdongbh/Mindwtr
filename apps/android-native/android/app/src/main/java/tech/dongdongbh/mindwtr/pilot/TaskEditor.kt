package tech.dongdongbh.mindwtr.pilot

import androidx.compose.runtime.key
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.systemBars
import androidx.compose.ui.draw.drawBehind
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.net.toUri
import android.content.Intent
import org.json.JSONArray
import kotlinx.coroutines.delay
import org.json.JSONObject
import org.json.JSONTokener
import java.util.UUID


fun draftLiteral(value: Any?): String = when (value) {
    null, JSONObject.NULL -> "null"
    is String -> JSONObject.quote(value)
    else -> value.toString()
}

private fun InboxViewModel.viewedRows(editorId: String) = taskView?.takeIf { it.getString("id") == editorId }?.menuObjects("rows").orEmpty()

private fun projectOpen(project: JSONObject?, follow: (JSONObject) -> Unit): Pair<String, () -> Unit>? = project?.let {
    it.getString("accessibilityLabel") to { follow(JSONObject().put("kind", "project").put("id", it.getString("id"))) }
}

private fun InboxViewModel.tokenOpen(editorId: String, token: String, selected: Boolean, follow: (JSONObject) -> Unit): Pair<String, () -> Unit>? {
    if (!selected) return null
    val label = viewedRows(editorId).filter { it.getString("type") == "tokens" }.flatMap { it.menuObjects("items") }
        .firstOrNull { it.getString("value") == token }?.getString("accessibilityLabel") ?: return null
    return label to { follow(JSONObject().put("kind", "token").put("value", token)) }
}

internal fun linkAfterSave(owner: TaskEditor?, open: TaskEditor?, previewCompletion: Boolean): JSONObject? =
    owner?.followAfterSave?.takeIf { !previewCompletion || open?.session == owner.session }?.let(::JSONObject)

private fun draftValue(literal: String?): Any = JSONTokener(literal ?: "null").nextValue()


fun draftJson(values: Map<String, String?>): String =
    JSONObject().apply { values.forEach { (field, literal) -> put(field, draftValue(literal)) } }.toString()

private fun JSONArray.texts() = List(length()) { getString(it) }
private fun JSONArray.objects() = List(length()) { getJSONObject(it) }


data class EditorSection(val id: String, val titleKey: String?, val fields: List<String>, val filledCount: Int, val open: Boolean,

                         val help: JSONObject? = null)
data class EditorChoice(val id: String, val title: String)

data class SomedayChoice(val id: String, val title: String, val selected: Boolean, val viewSectionIds: String)

data class RowValue(val text: String, val tone: String, val chipText: String? = null)

internal enum class RowOpen { MENU, SHEET, PICKER }

internal const val ROW_MAX_WIDTH_DP = 480

internal val ROW_FIELDS = setOf(
    "status", "destination", "project", "area", "section",
    "startTime", "dueDate", "reviewAt", "recurrence",
    "priority", "energyLevel", "timeEstimate", "assignedTo",
)

private val ROW_TONES = setOf("value", "placeholder", "danger")

internal fun readRowValues(json: JSONObject?): Map<String, RowValue> {
    if (json == null) return emptyMap()
    val result = LinkedHashMap<String, RowValue>()
    val keys = json.keys()
    while (keys.hasNext()) {
        val key = keys.next()
        val entry = json.optJSONObject(key) ?: continue
        val rawText = entry.opt("text") as? String ?: continue
        val rawTone = entry.opt("tone") as? String
        val tone = if (rawTone in ROW_TONES) rawTone!! else "value"
        result[key] = RowValue(rawText, tone, entry.opt("chipText") as? String)
    }
    return result
}

internal fun rowOpens(field: String): RowOpen = when (field) {
    "status", "priority", "energyLevel", "timeEstimate" -> RowOpen.MENU
    "project", "area", "destination", "section" -> RowOpen.PICKER
    else -> RowOpen.SHEET
}

internal fun rowGroups(fields: List<String>, isRow: (String) -> Boolean): List<Pair<Boolean, List<String>>> {
    val groups = ArrayList<Pair<Boolean, MutableList<String>>>()
    for (field in fields) {
        val row = isRow(field)
        if (groups.isNotEmpty() && groups.last().first == row) {
            groups.last().second.add(field)
        } else {
            groups.add(row to mutableListOf(field))
        }
    }
    return groups.map { it.first to it.second.toList() }
}

internal fun rowSemantics(label: String, value: RowValue, overdue: String): String =
    if (value.tone == "danger" && overdue.isNotEmpty()) "$label, ${value.text}, $overdue" else "$label, ${value.text}"

internal fun statusRowSemantics(label: String, value: RowValue): String = "$label: ${value.text}"

internal fun rowStacks(fontScale: Float): Boolean = fontScale >= 1.6f

internal val HEADER_FIELDS = listOf("status", "project", "area")

internal fun completionSlotReserved(fields: List<String>, status: String) = "status" in fields && status in setOf("inbox", "next", "waiting", "someday")

internal fun cardShowsField(id: String, hasProject: Boolean): Boolean = when (id) {
    in HEADER_FIELDS -> false
    "section" -> hasProject
    else -> true
}


class EditorModel(val source: String) {
    private val root = JSONObject(source)
    private val reply = root.getJSONObject("model").also { check(it.getInt("version") == 1) { "Unsupported core contract" } }
    val id: String = reply.getString("id")
    val readOnly = reply.getBoolean("readOnly")
    val canPreserveChecklistOnRepeat = reply.optBoolean("canPreserveChecklistOnRepeat")

    val canCancel = reply.optBoolean("canCancel")
    val canSkipOccurrence = reply.optBoolean("canSkipOccurrence")
    val cancelLabel: String = reply.optString("cancelLabel")
    val captured: JSONObject? = reply.optJSONObject("captured")

    val scheduleBase: JSONObject? = reply.optJSONObject("scheduleBase")
    val recurrenceBase: JSONObject? = reply.optJSONObject("recurrenceBase")
    val focusStar: JSONObject = reply.getJSONObject("focusStar")

    val draft: Map<String, String> = reply.getJSONObject("draft").let { d -> d.keys().asSequence().associateWith { draftLiteral(d.get(it)) } }
    private val layout = reply.getJSONObject("layout")
    val sections = layout.getJSONArray("sections").objects().map {
        EditorSection(it.getString("id"), if (it.isNull("titleKey")) null else it.getString("titleKey"),
            it.getJSONArray("fields").texts(), it.getInt("filledCount"), it.getBoolean("open"), it.optJSONObject("help"))
    }
    val showSomedaySection = layout.getBoolean("showSomedaySection")
    val mainFields: List<String>? = layout.optJSONArray("mainFields")?.texts()
    val dailyInterval = layout.getJSONObject("recurrence").getInt("dailyInterval")
    val monthlyPattern: String = layout.getJSONObject("recurrence").getString("monthlyPattern")
    private val options = reply.getJSONObject("options")
    val statuses = options.getJSONArray("statuses").texts()
    val priorities = options.getJSONArray("priorities").texts()
    val energyLevels = options.getJSONArray("energyLevels").texts()

    val recurrences = options.getJSONArray("recurrences").objects().map { it.getString("value") to it.getString("labelKey") }

    val timeEstimates = options.getJSONArray("timeEstimates").objects().map { it.getString("value") to it.getString("label") }
    val projects = options.getJSONArray("projects").objects().map { EditorChoice(it.getString("id"), it.getString("title")) }
    val deferredProjectIds = options.getJSONArray("projects").objects().filter { it.optBoolean("deferred") }.map { it.getString("id") }.toSet()
    val projectSections = options.getJSONArray("sections").objects().map { EditorChoice(it.getString("id"), it.getString("title")) }
    val areas = options.getJSONArray("areas").objects().map { EditorChoice(it.getString("id"), it.getString("name")) }
    val somedaySections = options.getJSONArray("somedaySections").objects().map {
        SomedayChoice(it.getString("id"), it.getString("title"), it.getBoolean("selected"), draftLiteral(it.opt("viewSectionIds")))
    }
    private val content = root.getJSONObject("content")

    val checklistBase: String = content.getJSONArray("checklistBase").toString()

    val attachmentsBase: String = content.optJSONArray("attachmentsBase")?.toString() ?: "[]"

    val taskRevision: String = content.optString("taskRevision")

    val checklistField: JSONObject? = root.optJSONObject("field")

    val fields = EditorFields(reply.getJSONObject("fields"))

    val displayValues: Map<String, RowValue> = readRowValues(reply.optJSONObject("displayValues"))
    val priorityChoices: Map<String, Pair<String, String>> = reply.optJSONArray("priorityChoices")?.objects().orEmpty()
        .associate { it.getString("value") to (it.getString("label") to if (it.isNull("hint")) "" else it.getString("hint")) }


    fun edited(model: JSONObject, field: JSONObject?) = of(model, content, field)

    val seen: JSONObject get() = JSONObject().put("draft", reply.getJSONObject("draft")).put("scheduleBase", scheduleBase).put("recurrenceBase", recurrenceBase)
        .put("checklistBase", content.getJSONArray("checklistBase")).put("taskRevision", taskRevision)


    fun asSeen(seen: JSONObject): EditorModel = EditorModel(JSONObject(source).apply {
        val draft = getJSONObject("model").getJSONObject("draft")
        val before = seen.getJSONObject("draft")
        before.keys().forEach { field -> if (draft.has(field)) draft.put(field, before.get(field)) }
        for (base in listOf("scheduleBase", "recurrenceBase")) getJSONObject("model").put(base, seen.optJSONObject(base))
        getJSONObject("content").put("checklistBase", seen.getJSONArray("checklistBase")).put("taskRevision", seen.getString("taskRevision"))
    }.toString())

    companion object {
        fun of(model: JSONObject, content: JSONObject, field: JSONObject? = null) =
            EditorModel(JSONObject().put("model", model).put("content", content).apply { field?.let { put("field", it) } }.toString())
    }
}


fun sameAttachments(left: String, right: String): Boolean {
    val print = { text: String -> JSONArray(text).objects().map { listOf(it.getString("id"), it.optString("uri"), it.optString("title"), it.optString("deletedAt")) } }
    return print(left) == print(right)
}


fun sameChecklist(left: String, right: String): Boolean {
    val items = { text: String -> JSONArray(text).objects().map { Triple(it.getString("id"), it.getString("title"), it.getBoolean("isCompleted")) } }
    return items(left) == items(right)
}


data class PendingEdit(val seq: Long, val edit: String, val field: String?)


data class QuickDate(val label: String, val selected: Boolean, val value: String)


class DatePart(json: JSONObject) {
    val value: String = json.getString("value")
    val label: String = json.getString("label")
    val hasTime = json.getBoolean("hasTime")
    val dateOnly: String = json.getString("dateOnly")
    val pickerDate: String = json.getJSONObject("picker").getString("date")
    val pickerTime: String = json.getJSONObject("picker").getString("time")
    val quickDates = json.getJSONArray("quickDates").objects().map { QuickDate(it.getString("label"), it.getBoolean("selected"), it.getString("value")) }
}


class EditorFields(json: JSONObject) {
    val dates = listOf("startTime", "dueDate", "reviewAt").associateWith { DatePart(json.getJSONObject(it)) }

    val dateIssue: String = json.getString("dateIssue")

    val relativeStart: JSONObject? = json.optJSONObject("relativeStart")
    val recurrence: JSONObject = json.getJSONObject("recurrence")
    val reminders: JSONObject = json.getJSONObject("reminders")
    val timeEstimate: JSONObject = json.getJSONObject("timeEstimate")
    val timeSpent = json.getJSONObject("timeSpent").getBoolean("enabled")
}


const val CHECKLIST_ADD = "checklistAdd"


val TYPED_FIELDS = listOf("contexts", "tags", "assignedTo")


internal val TOKEN_FIELDS = listOf("contexts", "tags")
internal val CHIP_FIELDS = listOf("timeEstimate", "energyLevel", "priority")
internal val DATE_CHIP_LABELS = linkedMapOf("startTime" to "taskEdit.startChip", "dueDate" to "taskEdit.dueChip", "reviewAt" to "taskEdit.reviewChip")
internal const val TOKEN_SHEET = "tokens"


internal val SCHEDULE_FIELDS = listOf("startTime", "dueDate", "reviewAt", "recurrence")
internal const val SCHEDULE_SHEET = "schedule"


internal fun scheduledFields(present: Collection<String>, value: (String) -> RowValue): List<String> =
    SCHEDULE_FIELDS.filter { it in present && value(it).tone != "placeholder" }


internal fun schedulePicker(open: String?): String = if (open == null) SCHEDULE_SHEET else "$SCHEDULE_SHEET:$open"


internal fun scheduleOpenField(picker: String): String? = picker.removePrefix("$SCHEDULE_SHEET:").takeIf { it in SCHEDULE_FIELDS }


internal fun chipValue(value: RowValue): RowValue = value.copy(text = value.chipText ?: value.text)

internal fun dateChipText(template: String, date: String): String = template.replace("{{date}}", date)


internal fun chippedFields(present: Collection<String>, value: (String) -> String, keepsRow: (String) -> Boolean): List<String> =
    CHIP_FIELDS.filter { it in present && value(it).isNotEmpty() && !keepsRow(it) }


internal fun selectedTokens(typed: String, shown: EditorSuggestions?): List<String> =
    shown?.takeIf { it.text == typed && it.draftTokens.isNotEmpty() }?.draftTokens
        ?: tokenSegments(typed)


internal fun joinTokens(selected: List<String>, typed: String): String =
    (selected + listOfNotNull(typed.trim().takeIf { it.isNotEmpty() })).joinToString(", ")


internal fun asToken(word: String, prefix: Char): String? {
    val text = word.trim()
    val name = text.trimStart('@', '#').trim()
    if (name.isEmpty()) return null
    return if (text.startsWith(prefix)) text else "$prefix$name"
}


internal fun typedEdit(selected: List<String>, input: String, prefix: Char): Pair<String, String> {
    val parts = input.split(',')
    val committed = parts.dropLast(1).mapNotNull { asToken(it, prefix) }
    val rest = if (parts.size > 1) parts.last().trimStart() else parts.last()
    return joinTokens(committed.fold(selected) { tokens, token -> if (token in tokens) tokens else tokens + token }, rest) to rest
}


internal fun typedTokens(typed: String, draft: String, shown: EditorSuggestions?): List<String> {
    if (typed.isBlank()) return selectedTokens(draft, shown)
    val segments = tokenSegments(draft)
    return if (segments.lastOrNull() == typed.trim()) segments.dropLast(1) else segments
}


internal fun tokenSegments(text: String): List<String> {
    val segments = mutableListOf<String>()
    val segment = StringBuilder()
    var quoted = false
    for (ch in text) {
        if (ch == '"') quoted = !quoted
        if (ch == ',' && !quoted) {
            segments += segment.toString().trim()
            segment.clear()
        } else segment.append(ch)
    }
    segments += segment.toString().trim()
    return segments.filter { it.isNotEmpty() }
}


internal fun toggled(tokens: List<String>, token: String): List<String> = if (token in tokens) tokens - token else tokens + token


internal fun addChipNamed(selected: Collection<List<String>>): Boolean = selected.all { it.isEmpty() }


internal fun typedMatches(typed: String, shown: EditorSuggestions?): List<Pair<String, String>> =
    shown?.matches?.takeIf { typed.isNotBlank() }.orEmpty()


data class EditorSuggestions(val text: String, val draftValue: String, val matches: List<Pair<String, String>>, val quick: List<Triple<String, Boolean, String>>,
    val browse: List<TokenBrowseOption> = emptyList(), val draftTokens: List<String> = emptyList()) {
    companion object {
        fun parse(text: String, json: JSONObject) = EditorSuggestions(text, json.getString("draftValue"),
            json.getJSONArray("matches").objects().map { it.getString("value") to it.getString("text") },
            json.getJSONArray("quick").objects().map { Triple(it.getString("value"), it.getBoolean("selected"), it.getString("text")) },
            tokenBrowseOptions(json.optJSONArray("browse")),
            json.optJSONArray("draftTokens")?.let { tokens -> List(tokens.length()) { tokens.getString(it) } }.orEmpty())
    }
}


private fun rowIds(checklist: String): List<String> = JSONArray(checklist).objects().map { it.getString("id") }

private fun rowTitles(checklist: String): List<String> = JSONArray(checklist).objects().map { it.getString("title") }

private fun withoutRows(checklist: String, gone: Set<String>): String =
    JSONArray(JSONArray(checklist).objects().filter { it.getString("id") !in gone }).toString()

internal fun byRowId(edit: String, checklist: String): String {
    val sent = checklistEditOf(edit)?.takeIf { it.has("index") || it.has("from") } ?: return edit
    val index = sent.optInt("index", sent.optInt("from"))
    val row = rowIds(checklist).getOrNull(index) ?: return edit
    if (sent.has("to")) sent.put("step", sent.getInt("to") - index)
    return JSONObject().put("checklist", sent.put("itemId", row).apply { remove("index"); remove("from"); remove("to") }).toString()
}


data class RestoredEditor(val editor: TaskEditor, val changesDropped: Boolean, val owedSave: JSONObject? = null)

internal fun checklistEditOf(edit: String): JSONObject? = edit.takeIf { it.isNotEmpty() }?.let { JSONObject(it).optJSONObject("checklist") }


data class TaskEditor(
    val model: EditorModel, val edited: Map<String, String>, val inputs: Map<String, String> = emptyMap(),
    val resolved: Map<String, String> = emptyMap(), val bases: Map<String, String> = emptyMap(), val waitingFor: String? = null,

    val view: EditorModel = model,

    val session: String = UUID.randomUUID().toString(),

    val pending: List<PendingEdit> = emptyList(),
    val nextSeq: Long = 1,
    val checklist: String? = null,
    val main: Set<String>? = model.mainFields?.toSet(),
    val moreOpen: Boolean = false,


    val attachments: String? = null,
    val attachmentsFrom: String? = null,


    val checklistFrom: String? = null,

    val checklistAdd: String = "",
    val previewCompletionSeq: Long? = null,
    val followAfterSave: String? = null,
    val afterSave: SavedAction? = null,
) {
    val id get() = model.id
    val readOnly get() = model.readOnly
    private fun loaded(field: String) = model.draft[field] ?: "null"
    private fun base(field: String) = bases[field] ?: loaded(field)
    fun value(field: String): Any = draftValue(edited[field] ?: loaded(field))
    fun text(field: String) = value(field) as? String ?: ""
    fun flag(field: String) = value(field) == true

    val patch: Map<String, String?> get() = edited.filter { (field, literal) -> literal != base(field) }

    val base: Map<String, String?> get() = patch.keys.associateWith { base(it) }

    private fun withEdits(changes: Map<String, String>) =
        copy(edited = edited + changes, bases = bases + changes.keys.associateWith { base(it) })

    fun edit(changes: Map<String, Any?>) = withEdits(changes.mapValues { draftLiteral(it.value) })


    fun input(field: String) = inputs[field] ?: (draftValue(loaded(field)) as? String ?: "")

    fun unresolved(field: String) = input(field) != (resolved[field] ?: (draftValue(loaded(field)) as? String ?: ""))
    val waiting get() = TYPED_FIELDS.any(::unresolved)

    val typedRowStale get() = TYPED_FIELDS.any { it in ROW_FIELDS && (view.draft[it] ?: "null") != (edited[it] ?: loaded(it)) }

    fun typedRowsSettled(): TaskEditor =
        if (typedRowStale && pending.isEmpty() && !readOnly && previewCompletionSeq == null) queued("", null) else this

    val checklistNow get() = checklist ?: model.checklistBase
    val checklistChanged get() = checklist != null && !sameChecklist(checklist, checklistFrom ?: model.checklistBase)

    val checklistSave: String get() = if (!checklistChanged) "" else
        JSONObject().put("base", JSONArray(checklistFrom ?: model.checklistBase)).put("value", JSONArray(checklistNow)).toString()

    val attachmentsNow get() = attachments ?: model.attachmentsBase
    val attachmentsChanged get() = attachments != null && !sameAttachments(attachments, attachmentsFrom ?: model.attachmentsBase)

    val attachmentsSave: String get() = if (!attachmentsChanged) "" else
        JSONObject().put("base", JSONArray(attachmentsFrom ?: model.attachmentsBase)).put("value", JSONArray(attachmentsNow)).toString()

    fun withAttachments(next: String) = copy(attachments = next, attachmentsFrom = attachmentsFrom ?: model.attachmentsBase)

    fun withChecklist(next: String?) = copy(checklist = next, checklistFrom = if (next == null) checklistFrom else checklistFrom ?: model.checklistBase)

    val dirty get() = patch.isNotEmpty() || waiting || checklistChanged || attachmentsChanged || checklistAdd.isNotBlank()


    fun closesOnNavigation(editsPending: Boolean, covered: Boolean) = readOnly || (!dirty && !editsPending && waitingFor == null && !covered)


    fun checklistAddQueued(): TaskEditor = checklistAdd.trim().takeIf { it.isNotEmpty() }?.let { title ->
        copy(checklistAdd = "").queued(JSONObject().put("checklist", JSONObject().put("kind", "append").put("title", title)).toString(), CHECKLIST_ADD)
    } ?: this


    fun previewCompletionQueued(backdated: JSONObject? = null): TaskEditor {
        if (previewCompletionSeq != null || readOnly || text("status") !in setOf("inbox", "next", "waiting", "someday")) return this
        val prepared = checklistAddQueued()
        val done = backdated ?: JSONObject().put("type", "fields").put("patch", JSONObject().put("status", "done"))
        return prepared.queued(done.toString(), "status").copy(previewCompletionSeq = prepared.nextSeq)
    }

    fun refused(edit: PendingEdit): TaskEditor = copy(pending = pending.drop(1).filter { it.seq != previewCompletionSeq }, previewCompletionSeq = null).let { next ->
        if (edit.field != CHECKLIST_ADD || next.checklistAdd.isNotBlank()) next
        else next.copy(checklistAdd = JSONObject(edit.edit).getJSONObject("checklist").getString("title"))
    }

    fun typed(field: String, text: String) = copy(inputs = inputs + (field to text))

    fun savingThenOpening(link: JSONObject) = copy(followAfterSave = link.toString(), afterSave = null)

    fun savingThen(action: SavedAction) = copy(followAfterSave = null, afterSave = action)

    val stepAfterSave get() = followAfterSave != null || afterSave != null

    fun withoutStepAfterSave() = if (stepAfterSave) copy(followAfterSave = null, afterSave = null) else this

    fun startingSave(owed: FailedAction?, next: FailedAction) =
        if (owed == null || owed.requestId == next.requestId) this else withoutStepAfterSave()


    val checklistStructurePending get() = pending.any { queued ->
        checklistEditOf(queued.edit)?.let { checklist ->
            when (checklist.optString("kind")) {
                "move", "remove", "insertAfter", "add", "append" -> true
                "rename" -> checklist.optString("text").any { it == '\n' || it == '\r' }
                else -> false
            }
        } == true
    }


    fun queued(edit: String, field: String?): TaskEditor {
        val checklist = checklistEditOf(edit)
        if (checklist != null && (checklist.has("index") || checklist.has("from")) && checklistStructurePending) return this
        return copy(pending = pending + PendingEdit(nextSeq, byRowId(edit, checklistNow), field), nextSeq = nextSeq + 1)
    }

    fun pendingFor(field: String) = pending.any { it.field == field }


    fun fullDraft(): Map<String, String> = (model.draft.keys + edited.keys).associateWith { edited[it] ?: loaded(it) }


    fun viewed(reply: EditorModel, sent: Map<String, String>): TaskEditor {
        val current = fullDraft()
        val combined = (reply.draft.keys + current.keys).associateWith { field ->
            if ((current[field] ?: "null") != (sent[field] ?: "null")) current[field] ?: "null" else reply.draft[field] ?: "null"
        }
        return withEdits(combined.filter { (field, literal) -> literal != (edited[field] ?: loaded(field)) }).copy(view = reply).absorbed(moreOpen)
    }

    private fun absorbed(keepSplit: Boolean) = if (keepSplit) this else copy(main = main?.plus(view.mainFields.orEmpty()))

    fun withMoreFields(open: Boolean) = copy(moreOpen = open).absorbed(open)


    fun resolve(field: String, text: String, draftValue: String) =
        if (field !in inputs || input(field) != text) this
        else withEdits(mapOf(field to draftLiteral(draftValue))).copy(resolved = resolved + (field to text))


    fun assignWaiting(person: String) =
        copy(inputs = inputs + ("assignedTo" to person), resolved = resolved + ("assignedTo" to person), waitingFor = null)


    fun reloaded(fresh: EditorModel, keepChecklist: Boolean = false): TaskEditor {
        val kept = { field: String -> (fresh.draft[field] ?: "null") == base(field) }

        val list = checklist?.takeIf { keepChecklist || sameChecklist(fresh.checklistBase, model.checklistBase) }


        return TaskEditor(fresh, edited.filterKeys(kept), inputs.filterKeys(kept), resolved.filterKeys(kept), waitingFor = waitingFor, view = view,
            checklist = list, main = main, moreOpen = moreOpen, attachments = attachments, attachmentsFrom = attachmentsFrom, checklistFrom = checklistFrom.takeIf { list != null },
            checklistAdd = checklistAdd)
    }


    fun renewed(fresh: EditorModel): TaskEditor = TaskEditor(fresh, emptyMap(), session = session, nextSeq = nextSeq,
        main = main?.plus(fresh.mainFields.orEmpty()), moreOpen = moreOpen)


    private fun withTextAsNewRows(texts: Collection<String>, dropped: Boolean): RestoredEditor =
        RestoredEditor(texts.map { it.trim() }.filter { it.isNotEmpty() && it !in rowTitles(checklistNow) }.fold(this) { editor, text ->
            editor.queued(JSONObject().put("checklist", JSONObject().put("kind", "append").put("title", text)).toString(), CHECKLIST_ADD)
        }, dropped)


    private fun typedOntoUnknownValues(): RestoredEditor {
        val unknown = TOKEN_FIELDS.filter { it in inputs && it !in bases && unresolved(it) }.associateWith { draftLiteral("") }
        val known = copy(bases = bases + unknown, pending = pending.map { if (checklist == null) it else it.copy(edit = byRowId(it.edit, checklist)) })
        val (lost, kept) = known.pending.partition { edit -> checklistEditOf(edit.edit)?.let { it.has("index") || it.has("from") } == true }
        val texts = lost.mapNotNull { edit -> checklistEditOf(edit.edit)!!.let { sent -> sent.optString("text").takeIf { sent.has("text") }?.let { sent.optInt("index") to it } } }
        return known.copy(pending = kept).withTextAsNewRows(texts.toMap().values, lost.isNotEmpty())
    }


    private fun withoutGoneRows(present: Set<String>, alreadyDropped: Boolean): RestoredEditor {
        val before = JSONArray(checklistFrom ?: model.checklistBase).objects().associate { it.getString("id") to (it.getString("title") to it.getBoolean("isCompleted")) }
        val gone = before.keys - present
        if (gone.isEmpty()) return RestoredEditor(this, alreadyDropped)
        val changed = JSONArray(checklistNow).objects().associate { it.getString("id") to (it.getString("title") to it.getBoolean("isCompleted")) }
            .filter { (id, row) -> id in gone && row != before[id] }
        val (lost, kept) = pending.partition { checklistEditOf(it.edit)?.optString("itemId") in gone }
        val sent = lost.mapNotNull { checklistEditOf(it.edit) }.filter { it.getString("kind") != "remove" }
            .filterNot { it.getString("kind") == "insertAfter" && it.optString("text", before.getValue(it.getString("itemId")).first) == before.getValue(it.getString("itemId")).first }
        val texts = (changed.mapValues { it.value.first } + sent.filter { it.has("text") }.associate { it.getString("itemId") to it.getString("text") })
            .filter { (id, text) -> text != before.getValue(id).first }
        return copy(model = model.asSeen(model.seen.put("checklistBase", JSONArray(withoutRows(model.checklistBase, gone)))),
            checklist = checklist?.let { withoutRows(it, gone) }, checklistFrom = checklistFrom?.let { withoutRows(it, gone) }, pending = kept)
            .withTextAsNewRows(texts.values, alreadyDropped || changed.isNotEmpty() || sent.isNotEmpty())
    }


    fun state(): JSONObject = JSONObject().put("id", id).put("edited", JSONObject(edited)).put("bases", JSONObject(edited.keys.associateWith { base(it) }))
        .put("inputs", JSONObject(inputs)).put("resolved", JSONObject(resolved)).put("waitingFor", waitingFor ?: JSONObject.NULL)
        .put("edits", JSONArray().apply { pending.forEach { put(JSONObject().put("seq", it.seq).put("edit", it.edit).put("field", it.field ?: JSONObject.NULL)) } })
        .put("nextSeq", nextSeq).put("checklist", checklist ?: JSONObject.NULL)
        .put("main", main?.let { JSONArray(it.toList()) } ?: JSONObject.NULL).put("moreOpen", moreOpen)
        .put("attachments", attachments ?: JSONObject.NULL).put("attachmentsFrom", attachmentsFrom ?: JSONObject.NULL)
        .put("checklistFrom", checklistFrom ?: JSONObject.NULL)
        .put("checklistAdd", checklistAdd)
        .put("previewCompletionSeq", previewCompletionSeq ?: JSONObject.NULL)
        .put("followAfterSave", followAfterSave ?: JSONObject.NULL)
        .put("afterSave", afterSave?.let { JSONObject().put("kind", it.kind).put("title", it.title ?: JSONObject.NULL) } ?: JSONObject.NULL)

    companion object {
        fun open(model: EditorModel, moreOpen: Boolean) = TaskEditor(model, emptyMap(), moreOpen = moreOpen)


        fun restore(fresh: EditorModel, saved: JSONObject): RestoredEditor {
            val seen = saved.optJSONObject("seen")
            val restored = read(if (seen == null) fresh else fresh.asSeen(seen), saved)
            val known = if (seen == null) restored.typedOntoUnknownValues() else RestoredEditor(restored, false)
            val present = rowIds(fresh.checklistBase).toSet()
            return known.editor.withoutGoneRows(present, known.changesDropped).copy(owedSave = saved.optJSONObject("pending")?.let { owedWithNewRows(it, present) })
        }

        private fun owedWithNewRows(owed: JSONObject, present: Set<String>): JSONObject {
            val change = owed.optString("checklist").takeIf { it.isNotEmpty() }?.let(::JSONObject) ?: return owed
            val gone = change.getJSONArray("base").objects().associate { it.getString("id") to it.getString("title") }.filterKeys { it !in present }
            val rows = change.getJSONArray("value").objects()
            val value = rows.map { row ->
                val before = gone[row.getString("id")]
                if (before == null || before == row.getString("title")) row else JSONObject(row.toString()).put("id", UUID.randomUUID().toString())
            }
            if (value == rows) return owed
            return JSONObject(owed.toString()).put("checklist", change.put("value", JSONArray(value)).toString()).put("requestId", UUID.randomUUID().toString())
        }

        private fun read(model: EditorModel, saved: JSONObject): TaskEditor {
            fun map(name: String) = saved.getJSONObject(name).let { m -> m.keys().asSequence().associateWith { m.getString(it) } }

            val edits = saved.optJSONArray("edits")?.objects().orEmpty().map {
                PendingEdit(it.getLong("seq"), it.getString("edit"), if (it.isNull("field")) null else it.getString("field"))
            }
            return TaskEditor(model, map("edited"), map("inputs"), map("resolved"), map("bases"),
                if (saved.isNull("waitingFor")) null else saved.getString("waitingFor"),
                pending = edits, nextSeq = saved.optLong("nextSeq", (edits.maxOfOrNull { it.seq } ?: 0) + 1),
                checklist = if (saved.isNull("checklist")) null else saved.optString("checklist").ifEmpty { null }, main = if (saved.has("main")) saved.optJSONArray("main")?.texts()?.toSet() else model.mainFields?.toSet(),
                moreOpen = if (saved.has("moreOpen")) saved.getBoolean("moreOpen") else saved.optString("tab", "task") == "task",
                attachments = saved.optString("attachments").takeIf { saved.has("attachments") && !saved.isNull("attachments") },
                attachmentsFrom = saved.optString("attachmentsFrom").takeIf { saved.has("attachmentsFrom") && !saved.isNull("attachmentsFrom") },

                checklistFrom = saved.optString("checklistFrom").takeIf { saved.has("checklistFrom") && !saved.isNull("checklistFrom") },
                checklistAdd = saved.optString("checklistAdd"),
                previewCompletionSeq = saved.optLong("previewCompletionSeq").takeIf { saved.has("previewCompletionSeq") && !saved.isNull("previewCompletionSeq") },
                followAfterSave = saved.optString("followAfterSave").takeIf { saved.has("followAfterSave") && !saved.isNull("followAfterSave") },
                afterSave = saved.optJSONObject("afterSave")?.let { SavedAction(it.getString("kind"), if (it.isNull("title")) null else it.getString("title")) })
        }
    }
}


internal fun pickedDay(year: Int, month: Int, day: Int): String =
    "$year-${(month + 1).toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}"


internal fun pickedTime(hour: Int, minute: Int) = "${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}"


internal val PROJECT_DATE_FIELDS = listOf(Triple("startDate", "taskEdit.startDateLabel", "Start"), Triple("dueDate", "taskEdit.dueDateLabel", "Due"),
    Triple("reviewAt", "projects.reviewAt", "Review"))

private val PICKER_DAY = Regex("""(\d{4})-(\d{2})-(\d{2})""")


internal fun pickerStart(coreDate: String?): Triple<Int, Int, Int>? =
    coreDate?.let { PICKER_DAY.matchEntire(it) }?.destructured?.let { (year, month, day) -> Triple(year.toInt(), month.toInt() - 1, day.toInt()) }


internal fun pickerClock(coreTime: String): Pair<Int, Int> =
    coreTime.split(":").mapNotNull { it.toIntOrNull() }.let { if (it.size == 2) it[0] to it[1] else 0 to 0 }


private val ENERGY_ICONS = mapOf("low" to Lucide.BatteryLow, "medium" to Lucide.BatteryMedium, "high" to Lucide.BatteryFull)





internal fun pickerAfterMonthlyCustom(returnPicker: String?): String? = returnPicker

@OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)
@Composable
fun TaskEditorScreen(model: InboxViewModel, editor: TaskEditor) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors


    val failed = failedAction != null
    val locked = busy || failed || editor.readOnly || editor.previewCompletionSeq != null
    var confirmLeave by rememberSaveable { mutableStateOf(false) }

    var linkAfterLeave by rememberSaveable { mutableStateOf<String?>(null) }
    val context = LocalContext.current
    var picker by rememberSaveable { mutableStateOf<String?>(null) }
    var pickerReturn by rememberSaveable(editor.id) { mutableStateOf<String?>(null) }
    var rowMenu by rememberSaveable(editor.id) { mutableStateOf<String?>(null) }
    var typedContexts by rememberSaveable(editor.id) { mutableStateOf("") }
    var typedTags by rememberSaveable(editor.id) { mutableStateOf("") }
    val typed = { field: String -> if (field == "contexts") typedContexts else typedTags }
    val onTyped = { field: String, text: String -> if (field == "contexts") typedContexts = text else typedTags = text }
    var destinationQuery by rememberSaveable(picker) { mutableStateOf("") }

    var formViewport by remember { mutableIntStateOf(0) }
    val checklistFormScroll = rememberScrollState()
    var checklistFormBounds by remember { mutableStateOf(Rect.Zero) }
    var checklistDragging by remember { mutableStateOf(false) }

    var pickDate by rememberSaveable { mutableStateOf<String?>(null) }
    var pickTime by rememberSaveable { mutableStateOf<String?>(null) }

    var descriptionExpanded by rememberSaveable(editor.id) { mutableStateOf(false) }

    val pickerOpen = picker != null || pickDate != null || pickTime != null || descriptionExpanded || rowMenu != null
    DisposableEffect(pickerOpen) { editorPickerOpen = pickerOpen; onDispose { editorPickerOpen = false } }

    val leave = { if (editor.readOnly || (!editor.dirty && !editsPending)) closeEditor() else confirmLeave = true }
    key(taskBeside) { BackHandler(enabled = !failed && !(taskBeside && menu.listDialogOpen)) { if (!busy && editor.previewCompletionSeq == null) leave() } }


    val follow = { target: JSONObject ->
        if (target.getString("kind") == "external") {
            openExternalLink(context, target.getString("href")) { outcome -> anyTime({ it.logLinkHandoff(outcome, "markdown") }, {}) }
        }
        else if (editor.readOnly || (!editor.dirty && !editsPending)) followTaskTarget(target)
        else { linkAfterLeave = target.toString(); confirmLeave = true }
        Unit
    }

    LaunchedEffect(busy, failed) { if (!busy && !failed) pumpEdits() }

    LaunchedEffect(editor.typedRowStale, pickerOpen, busy, failed, editsPending) { if (!pickerOpen && !busy && !failed) settleTypedRows() }

    LaunchedEffect(editor.id, busy, failed) { if (!busy && !failed) TYPED_FIELDS.forEach { suggest(it, editor.input(it)) } }

    val viewKey = listOf(editor.text("description"), editor.text("status"), editor.text("projectId"), editor.value("contexts").toString(), editor.value("tags").toString(), editor.checklistNow, editor.attachments.orEmpty())
    LaunchedEffect(editor.id, viewKey, busy, failedAction) { if (!editor.readOnly && !busy && failedAction == null) { delay(200); readTaskView() } }

    val aiDraft = editor.fullDraft().toString()
    LaunchedEffect(editor.session, aiDraft, ai.destinationRevision, busy) { if (!busy) { delay(150); ai.readEditor() } }

    val headerStrip = if (LocalPaneFrame.current?.y == 0f) WindowInsets.systemBars.asPaddingValues().calculateTopPadding() else 0.dp
    Column(Modifier.fillMaxSize().background(c.bg).drawBehind { drawRect(c.cardBg, size = size.copy(height = headerStrip.toPx())) }
        .systemBarsPadding().semantics { testTagsAsResourceId = true }.testTag("task-editor")) {


        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).background(c.cardBg).rnBorderBottom(c.border).padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val saveEnabled = if (editor.readOnly) true else writable && !busy &&
                (failedAction == null || failedAction == saveDraftAction(editor)) && (editor.previewCompletionSeq == null || failedAction != null)
            val save = @Composable {
                if (editor.readOnly || editor.dirty || editsPending || failedAction == saveDraftAction(editor)) Box(Modifier.heightIn(min = 44.dp).widthIn(min = 44.dp)
                    .clickable(enabled = saveEnabled, role = Role.Button) { if (editor.readOnly) closeEditor() else saveEditor() },
                    contentAlignment = Alignment.CenterEnd) {
                    Text(t(if (editor.readOnly) "common.close" else "common.save"), style = rnText(18, 700), color = c.tint,
                        modifier = Modifier.fade(if (saveEnabled) 1f else 0.5f))
                }
            }
            if (editor.readOnly) {
                EditorMoreButton(model, editor)
                Spacer(Modifier.weight(1f))
                save()
            } else {
                val closeLabel = t("common.close")
                Box(Modifier.size(44.dp).clickable(enabled = !busy && !failed && editor.previewCompletionSeq == null, role = Role.Button, onClick = leave)
                    .semantics { contentDescription = closeLabel }, contentAlignment = Alignment.CenterStart) {
                    Icon(Lucide.X, null, tint = c.tint, modifier = Modifier.size(22.dp).fade(if (!busy && !failed) 1f else 0.5f))
                }
                Spacer(Modifier.weight(1f))
                save()
                EditorMoreButton(model, editor)
            }
        }

        error?.let { message ->

            FailureBanner(message) {
                if (conflict) RetryButton(model::reloadEditor, !busy && !failed && !editsPending)
                else OwedRetry(model)
            }
        }

        if (editor.readOnly) TaskViewTab(model, editor, locked, { picker = "status" }, follow, Modifier.weight(1f))
        else Column(Modifier.weight(1f).imePadding().onSizeChanged { formViewport = it.height }
            .onGloballyPositioned { checklistFormBounds = it.boundsInWindow() }
            .verticalScroll(checklistFormScroll, enabled = !checklistDragging).padding(20.dp).taskColumn().testTag("task-screen")) {
            CompositionLocalProvider(LocalFormViewport provides formViewport,
                LocalChecklistFormScroll provides ChecklistFormScroll(checklistFormScroll, checklistFormBounds) { checklistDragging = it }) {
                val completeLabel = viewedRows(editor.id).firstOrNull { it.getString("type") == "status" }?.menuText("completeLabel")
                val viewedProject = viewedRows(editor.id).firstNotNullOfOrNull { it.optJSONObject("project") }
                val circleSlot = completeLabel != null || completionSlotReserved(editor.view.sections.flatMap { it.fields }, editor.text("status"))
                Row(Modifier.bleedStart(CIRCLE_BLEED_DP.dp).fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.Top) {
                    if (completeLabel != null) CompletionCircle(model, editor, locked, completeLabel)
                    else Spacer(Modifier.width(if (circleSlot) 48.dp else CIRCLE_BLEED_DP.dp))
                    Box(Modifier.weight(1f)) {
                        EditorInput(editor.text("title"), { editText("title", it.replace(Regex("[\r\n]+"), " ")) }, null, !locked,
                            description = t("taskEdit.titleLabel"), tag = "task-editor-title", plain = true)
                    }
                    if (editor.text("status") != "archived") {
                        val focused = editor.flag("focusedToday")
                        val star = editor.view.focusStar
                        val blocked = star.optString("blockedText").takeIf { it.isNotEmpty() && it != "null" }
                        val starEnabled = !locked && (focused || star.getBoolean("canToggle"))
                        val actionLabel = t(if (focused) "agenda.removeFromFocus" else "agenda.addToFocus")
                        val starLabel = blocked ?: if (star.getBoolean("queued")) {
                            if (focused) "$actionLabel. ${t("agenda.focusWhenAvailable")}" else t("agenda.focusWhenAvailable")
                        } else actionLabel
                        Box(Modifier.padding(start = 4.dp).size(48.dp).clip(RoundedCornerShape(7.dp))
                            .clearAndSetSemantics {
                                contentDescription = starLabel
                                role = Role.Button
                                selected = focused
                                testTag = "task-edit-focus-star"
                                if (starEnabled) onClick { editFields(mapOf("focusedToday" to !focused)); true } else disabled()
                            }
                            .clickable(enabled = starEnabled, role = Role.Button) { editFields(mapOf("focusedToday" to !focused)) },
                            contentAlignment = Alignment.Center) {
                            FocusStar(focused, !starEnabled, 18, Modifier)
                        }
                    }
                }
                EditorHeaderChips(model, editor, locked, rowMenu == "status",
                    projectOpen(viewedProject, follow), { pickerReturn = null; picker = it }) { open ->
                    rowMenu = if (open) "status" else if (rowMenu == "status") null else rowMenu
                }

                EditorAIRows(model, locked)

                val present = editor.view.sections.flatMap { it.fields }
                val estimate = editor.view.fields.timeEstimate
                val chipped = chippedFields(present, editor::text) { it == "timeEstimate" && (estimate.getBoolean("customSelected") || editor.view.fields.timeSpent) }
                val scheduling = SCHEDULE_FIELDS.filter { it in present }
                TaskChips(model, editor, present.filter { it in TOKEN_FIELDS }, chipped, scheduling, locked, rowMenu, { rowMenu = it }, follow, typed,
                    { pickerReturn = null; picker = schedulePicker(it) }) { picker = TOKEN_SHEET }

                val shown = { fields: List<String> ->
                    fields.filter { id ->
                        when (id) {
                            in TOKEN_FIELDS, in SCHEDULE_FIELDS, in chipped -> false
                            else -> cardShowsField(id, editor.text("projectId").isNotEmpty())
                        }
                    }
                }
                val field = @Composable { id: String -> EditorField(model, editor, id, locked, { pickerReturn = null; picker = it }, { pickDate = it }, { pickTime = it },
                    { descriptionExpanded = true }, follow) }
                val sectionContent = @Composable { fields: List<String> ->
                    for ((isRows, group) in rowGroups(shown(fields)) { it in ROW_FIELDS }) {
                        if (isRows) {
                            val shape = RoundedCornerShape(10.dp)
                            Column(Modifier.widthIn(max = ROW_MAX_WIDTH_DP.dp).fillMaxWidth().padding(bottom = 12.dp)
                                .clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)) {
                                group.forEachIndexed { index, id ->
                                    if (index > 0) HorizontalDivider(Modifier.padding(start = 12.dp), thickness = Dp.Hairline, color = c.border)
                                    EditorRow(model, editor, id, locked, { pickerReturn = null; picker = it }, rowMenu == id) { open ->
                                        rowMenu = if (open) id else if (rowMenu == id) null else rowMenu
                                    }
                                }
                            }
                        } else {
                            group.forEach { field(it) }
                        }
                    }
                }
                val all = editor.view.sections.flatMap { it.fields }
                val main = editor.main ?: all.toSet()
                sectionContent(all.filter { it in main })
                if (editor.view.showSomedaySection) SomedaySections(model, editor, locked)
                val folded = editor.view.sections.map { it to shown(it.fields).filter { id -> id !in main } }.filter { it.second.isNotEmpty() }
                val foldedCount = folded.sumOf { it.second.size }
                if (foldedCount > 0) MoreFieldsRow(foldedCount, editor.moreOpen, model::toggleMoreFields)
                if (editor.moreOpen) for ((section, fields) in folded) {
                    if (section.titleKey != null) MoreFieldsHeading(editor.id, section)
                    sectionContent(fields)
                }
                CapturedLine(editor.view.captured)
                Spacer(Modifier.heightIn(min = 100.dp))
            }
        }
    }

    when (picker) {
        "destination" -> PickerDialog(t("task.destination"), { picker = null }, search = {
            ModalInput(destinationQuery, t("common.search"), t("task.destination"), Modifier.testTag("editor-destination-search")) { destinationQuery = it }
        }) {
            PickerItem(t("common.none")) { editFields(mapOf("projectId" to "", "areaId" to "")); picker = null }

            val projects = editor.view.projects.filter { destinationMatches(destinationQuery, it.title) }
            val areas = editor.view.areas.filter { destinationMatches(destinationQuery, it.title) }
            val (deferred, active) = projects.partition { it.id in editor.view.deferredProjectIds }
            PickerHeading(t("taskEdit.areaLabel"))
            for (area in areas) PickerItem(area.title) { editFields(mapOf("projectId" to "", "areaId" to area.id)); picker = null }
            PickerHeading(t("nav.projects"))
            for (project in active) PickerItem(project.title, "destination-project") { editFields(mapOf("projectId" to project.id)); picker = null }
            if (deferred.isNotEmpty()) PickerHeading(t("projects.deferredSection"))
            for (project in deferred) PickerItem(project.title, "destination-project") { editFields(mapOf("projectId" to project.id)); picker = null }
            if (projects.isEmpty() && areas.isEmpty()) Text(t("common.noMatches"), style = rnText(16, 400), color = LocalTheme.current.colors.secondaryText,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp).semantics { liveRegion = LiveRegionMode.Polite })
        }

        "status" -> PickerDialog(t("taskEdit.statusLabel"), { picker = null }) {
            for (status in editor.view.statuses) PickerItem(t("status.$status")) {
                picker = null
                if (status == "waiting" && editor.text("status") != status) openWaitingPrompt() else editFields(mapOf("status" to status))
            }
        }
        "section" -> PickerDialog(t("taskEdit.sectionLabel"), { picker = null }) {
            PickerItem(t("taskEdit.noSectionOption")) { editFields(mapOf("sectionId" to "")); picker = null }
            for (section in editor.view.projectSections) PickerItem(section.title) { editFields(mapOf("sectionId" to section.id)); picker = null }
        }
        MONTHLY_CUSTOM -> MonthlyCustomDialog(model, editor, locked) { picker = pickerAfterMonthlyCustom(pickerReturn); pickerReturn = null }
        TOKEN_SHEET -> TokenSheet(model, editor, editor.view.sections.flatMap { it.fields }.filter { it in TOKEN_FIELDS }, locked, follow, typed, onTyped) { picker = null }
        else -> if (picker?.startsWith(SCHEDULE_SHEET) == true) {
            ScheduleSheet(model, editor, SCHEDULE_FIELDS.filter { id -> editor.view.sections.any { id in it.fields } }, scheduleOpenField(picker.orEmpty()), locked,
                { picker = schedulePicker(it) }, { pickerReturn = picker; picker = it }, { pickDate = it }, { pickTime = it }, follow) { pickerReturn = null; picker = null }
        } else picker?.takeIf { it.startsWith("sheet:") }?.removePrefix("sheet:")?.let { sheetField ->
            EditorFieldSheet(model, editor, sheetField, locked, { pickerReturn = "sheet:$sheetField"; picker = it }, { pickDate = it }, { pickTime = it },
                { descriptionExpanded = true }, follow) { pickerReturn = null; picker = null }
        }
    }

    if (descriptionExpanded && !editor.readOnly) DescriptionFullscreen(model, editor, locked, follow) { descriptionExpanded = false }
    pickDate?.let { target ->

        val start = if (target == "until") editor.view.fields.recurrence.getString("until") else editor.view.fields.dates.getValue(target).pickerDate
        DayPickerDialog(start, { pickDate = null }) { day ->

            editDraft(if (target == "until") recurrenceEdit(JSONObject().put("kind", "until").put("date", day))
                else JSONObject().put("type", "pickDate").put("field", target).put("date", day))
        }
    }
    pickTime?.let { target ->

        val (hour, minute) = pickerClock(editor.view.fields.dates.getValue(target).pickerTime)
        ClockPickerDialog(hour, minute, { pickTime = null }) { time -> editDraft(JSONObject().put("type", "pickTime").put("field", target).put("time", time)) }
    }

    if (editor.waitingFor != null) WaitingPrompt(model, editor.waitingFor, locked)
    AIOverlays(model)

    if (editorMenu.layoutHelp) ThemedAlert(t("taskEdit.editorLayoutHelpLabel"), t("taskEdit.editorLayoutHelpText")) { editorMenu.layoutHelp = false }

    if (confirmLeave) {
        val stay = { confirmLeave = false; linkAfterLeave = null }
        ThemedAlert(t("taskEdit.discardChanges"), t("taskEdit.discardChangesDesc"), listOf(
            AlertButton(t("common.cancel"), "cancel", stay),
            AlertButton(t("common.discard"), "destructive") {
                confirmLeave = false
                val link = linkAfterLeave?.let(::JSONObject)
                linkAfterLeave = null
                if (link != null) followTaskTarget(link) else closeEditor()
            },
            AlertButton(t("common.save"), "default") {
                val link = linkAfterLeave?.let(::JSONObject)
                stay()
                if (link != null) saveEditorThenOpening(link) else saveAndLeave()
            },
        ), onDismiss = stay)
    }
}


@Composable
internal fun Modifier.taskColumn(): Modifier =
    if (LocalPaneFrame.current == null) this else wrapContentWidth(Alignment.CenterHorizontally).widthIn(max = TASK_TEXT_MAX_WIDTH.dp).fillMaxWidth()


@Composable
fun DayPickerDialog(start: String?, dismiss: () -> Unit, pick: (String) -> Unit) {
    val place = LocalDialogPlace.current
    val context = LocalContext.current
    val dark = LocalTheme.current.isDark
    val picked by rememberUpdatedState(pick)
    val dismissed by rememberUpdatedState(dismiss)
    DisposableEffect(start, dark, place) {
        val dialog = appDatePickerDialog(context, dark)
        pickerStart(start)?.let { (year, month, day) -> dialog.updateDate(year, month, day) }
        dialog.setOnDateSetListener { _, year, month, day -> picked(pickedDay(year, month, day)) }
        dialog.setOnDismissListener { dismissed() }
        dialog.showWithin(place)

        onDispose { dialog.setOnDismissListener(null); dialog.dismiss() }
    }
}


@Composable
fun ClockPickerDialog(hour: Int, minute: Int, dismiss: () -> Unit, is24Hour: Boolean? = null, pick: (String) -> Unit) {
    val place = LocalDialogPlace.current
    val context = LocalContext.current
    val dark = LocalTheme.current.isDark
    val picked by rememberUpdatedState(pick)
    val dismissed by rememberUpdatedState(dismiss)
    DisposableEffect(hour, minute, dark, is24Hour, place) {
        val dialog = appTimePickerDialog(context, dark, hour, minute, is24Hour) { h, m -> picked(pickedTime(h, m)) }
        dialog.setOnDismissListener { dismissed() }
        dialog.showWithin(place)
        onDispose { dialog.setOnDismissListener(null); dialog.dismiss() }
    }
}


private fun recurrenceEdit(edit: JSONObject) = JSONObject().put("type", "recurrence").put("edit", edit)


private fun InboxViewModel.setDate(field: String, value: String) =
    editDraft(JSONObject().put("type", "date").put("field", field).put("value", value))


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EditorField(model: InboxViewModel, editor: TaskEditor, id: String, locked: Boolean,
                        openPicker: (String) -> Unit, pickDate: (String) -> Unit, pickTime: (String) -> Unit,
                        expandDescription: () -> Unit, follow: (JSONObject) -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    when (id) {
        "assignedTo" -> FormGroup {
            FieldHeading(Lucide.User, t("taskEdit.assignedTo"))
            EditorInput(editor.input(id), { editInput(id, it) }, t("taskEdit.assignedToPlaceholder"), !locked, description = t("taskEdit.assignedTo"))
            val shown = suggestions[id]?.takeIf { it.text == editor.input(id) }
            if (shown != null && shown.matches.isNotEmpty()) SuggestionMenu(shown.matches, !locked) { editInput(id, it) }
        }
        "location" -> FormGroup {
            FieldHeading(Lucide.Navigation, t("taskEdit.locationLabel"))
            EditorInput(editor.text("location"), { editText("location", it) }, t("taskEdit.locationPlaceholder"), !locked, description = t("taskEdit.locationLabel"))
        }
        "description" -> FormGroup {
            var writing by rememberSaveable(editor.id) { mutableStateOf(false) }
            if (!writing) DescriptionAtRest(model, editor, locked, follow) { writing = true }
            else {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    val expandLabel = t("markdown.expand")
                    Box(Modifier.offset(x = 10.dp).size(44.dp).clickable(role = Role.Button, onClick = expandDescription).semantics { contentDescription = expandLabel },
                        contentAlignment = Alignment.Center) {
                        Icon(Ionicons.ExpandOutline, null, tint = c.tint, modifier = Modifier.size(20.dp))
                    }
                }
                NotePasteScope(model, editor.id) { paste ->
                    EditorInput(editor.text("description"), { editText("description", it) }, t("taskEdit.descriptionPlaceholder"), !locked,
                        singleLine = false, minHeight = 44, description = t("taskEdit.descriptionLabel"), assist = rememberMarkdownAssist(model, pairs = true, editor.id),
                        paste = paste, tag = "task-editor-note", autoFocus = true, blurred = { writing = false })
                }
            }
        }
        "dueDate", "startTime", "reviewAt" -> FormGroup {
            val part = editor.view.fields.dates.getValue(id)
            val label = t(when (id) { "dueDate" -> "taskEdit.dueDateLabel"; "startTime" -> "taskEdit.startDateLabel"; else -> "taskEdit.reviewDateLabel" })
            Row(verticalAlignment = Alignment.CenterVertically) {
                DateButton(part.label, label, !locked, Modifier.weight(1f)) { pickDate(id) }
                if (part.value.isNotEmpty()) {
                    SmallButton(Lucide.Clock, "${t("calendar.changeTime")} $label", !locked) { pickTime(id) }
                    if (part.hasTime) SmallTextButton(t("taskEdit.dateOnly"), "${t("taskEdit.dateOnly")} $label", !locked) { setDate(id, part.dateOnly) }
                    SmallButton(Lucide.CalendarX, "${t("common.clear")} $label", !locked) { setDate(id, "") }
                }
            }
            QuickDateChips(label, part.quickDates, !locked) { setDate(id, it) }
            if (id != "reviewAt" && editor.view.fields.dateIssue.isNotEmpty()) {
                Text(editor.view.fields.dateIssue, style = rnText(12, 600), color = c.warning, modifier = Modifier.padding(top = 8.dp))
            }
            if (id == "startTime") editor.view.fields.relativeStart?.let { RelativeStart(model, editor, it, locked) }
            if (id == "dueDate") Reminders(model, editor, locked)
        }
        "recurrence" -> FormGroup {
            RecurrenceField(model, editor, locked, pickDate, openPicker)
        }

        "checklist" -> TaskChecklist(model, editor, locked, follow)

        "attachments" -> FormGroup {
            FieldHeading(Lucide.Paperclip, t("attachments.title"))
            EditorAttachments(model, editor, locked)
        }
        else -> Unit
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TokenField(model: InboxViewModel, editor: TaskEditor, id: String, locked: Boolean, follow: (JSONObject) -> Unit,
                       typed: String, onTyped: (String) -> Unit) = with(model) {
    FormGroup {
        val contexts = id == "contexts"
        val label = t(if (contexts) "taskEdit.contextsLabel" else "taskEdit.tagsLabel")
        val scope = "editor-${editor.id}-$id"
        var browseExpanded by remember(scope) { mutableStateOf(false) }
        var browseQuery by remember(scope) { mutableStateOf("") }
        FieldHeading(if (contexts) Lucide.AtSign else Lucide.Tag, label)
        val prefix = if (contexts) '@' else '#'
        val tokens = typedTokens(typed, editor.input(id), suggestions[id])
        val type = { text: String ->
            val (draft, rest) = typedEdit(tokens, text, prefix)
            onTyped(rest)
            editInput(id, draft)
        }
        val pick = { draft: String ->
            onTyped("")
            editInput(id, draft)
        }
        if (tokens.isNotEmpty()) FlowRow(Modifier.padding(bottom = 4.dp).testTag("editor-$id-selected"), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            val removeLabel = t(if (contexts) "bulk.removeContext" else "bulk.removeTag")
            for (token in tokens) RemovableToken(token, "$removeLabel: $token", !locked) { editInput(id, joinTokens(tokens - token, typed)) }
        }
        TokenInput(typed, type, t(if (contexts) "taskEdit.contextsPlaceholder" else "taskEdit.tagsPlaceholder"),
            !locked, singleLine = true, description = label, tag = "editor-$id",
            commit = { if (typed.isNotBlank()) type("$typed,") }) {
            TokenBrowseInlineButton(scope, label, t("settings.browse"), browseExpanded) {
                browseExpanded = !browseExpanded
                browseQuery = ""
            }
        }
        val shown = suggestions[id]?.takeIf { it.text == editor.input(id) }
        if (browseExpanded) {
            Box(Modifier.padding(top = 4.dp)) {
                TokenBrowsePanel(scope, label, t("common.search"), t("common.noMatches"),
                    suggestions[id]?.browse.orEmpty().map { it.copy(selected = it.text in tokens) }, !locked && shown != null, browseQuery, { browseQuery = it }) { option ->
                    editInput(id, joinTokens(toggled(tokens, option.text), typed))
                }
            }
        }
        val matches = typedMatches(typed, shown)
        if (matches.isNotEmpty()) SuggestionMenu(matches, !locked) { pick(it) }
        if (shown != null && shown.quick.isNotEmpty()) FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((token) in shown.quick) {
                val selected = token in tokens
                FieldOpenMenu(tokenOpen(editor.id, token, selected, follow), id) { press ->
                    Chip(selected, !locked, token, { editInput(id, joinTokens(toggled(tokens, token), typed)) }, shape = RoundedCornerShape(14.dp), horizontal = 10, toggle = true,
                        longPress = press) { color ->
                        Text(token, style = rnText(13, 500), color = color)
                    }
                }
            }
        }
    }
}


@Composable
private fun RemovableToken(token: String, description: String, enabled: Boolean, remove: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(14.dp)
    Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button, onClick = remove)
        .clearAndSetSemantics { contentDescription = description; role = Role.Button; testTag = "editor-token-remove"; if (enabled) onClick { remove(); true } else disabled() },
        contentAlignment = Alignment.Center) {
        Row(Modifier.fade(if (enabled) 1f else 0.6f).clip(shape).background(c.tint).padding(start = 10.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(token, style = rnText(13, 500), color = c.onTint)
            Icon(Lucide.X, null, tint = c.onTint, modifier = Modifier.size(14.dp))
        }
    }
}


@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TaskChip(description: String, enabled: Boolean, tag: String, onClick: () -> Unit, longPress: Pair<String, () -> Unit>? = null,
                     content: @Composable RowScope.() -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(14.dp)
    Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp)
        .combinedClickable(enabled = enabled, role = Role.Button, onLongClickLabel = longPress?.first, onLongClick = longPress?.second, onClick = onClick)
        .clearAndSetSemantics {
            contentDescription = description
            role = Role.Button
            testTag = tag
            if (enabled) onClick { onClick(); true } else disabled()
            longPress?.let { (label, open) -> if (enabled) onLongClick(label) { open(); true } }
        }, contentAlignment = Alignment.Center) {
        Row(Modifier.fade(if (enabled) 1f else 0.6f).heightIn(min = 32.dp).clip(shape).background(c.filterBg).rnBorder(1.dp, c.border, shape)
            .padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp), content = content)
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskChips(model: InboxViewModel, editor: TaskEditor, tokenFields: List<String>, chipped: List<String>, scheduling: List<String>, locked: Boolean,
                      rowMenu: String?, onRowMenu: (String?) -> Unit, follow: (JSONObject) -> Unit, typed: (String) -> String,
                      openSchedule: (String?) -> Unit, editTokens: () -> Unit) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    if (tokenFields.isNotEmpty()) FlowRow(Modifier.fillMaxWidth().padding(bottom = 4.dp).testTag("task-chips-tokens"),
        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        val selected = tokenFields.associateWith { typedTokens(typed(it), editor.input(it), suggestions[it]) }
        for (field in tokenFields) {
            val label = t(if (field == "contexts") "taskEdit.contextsLabel" else "taskEdit.tagsLabel")
            for (token in selected.getValue(field)) {
                FieldOpenMenu(tokenOpen(editor.id, token, true, follow), field) { press ->
                    TaskChip("$label: $token", !locked, "task-chip-token", editTokens, press) {
                        Text(token, style = rnText(13, 500), color = c.text)
                    }
                }
            }
        }
        val add = t("taskEdit.addContextsOrTags")
        TaskChip(add, !locked, "task-chip-add", editTokens) {
            Icon(Lucide.Plus, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
            if (addChipNamed(selected.values)) Text(add, style = rnText(13, 500), color = c.secondaryText)
        }
    }
    val scheduled = scheduledFields(scheduling) { editorRowValue(editor, it) }
    if (scheduling.isNotEmpty()) FlowRow(Modifier.fillMaxWidth().padding(bottom = 4.dp).testTag("task-chips-schedule"), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (id in scheduled) {
            val value = chipValue(editorRowValue(editor, id))
            val overdue = value.tone == "danger"
            val template = DATE_CHIP_LABELS[id]
            val shown = if (template == null) value.text else dateChipText(t(template), value.text)
            TaskChip(rowSemantics(editorRowLabel(id), value, t("agenda.overdue")), !locked, "task-chip-$id", { openSchedule(id) }) {
                if (overdue) Icon(Lucide.TriangleAlert, null, tint = c.danger, modifier = Modifier.size(14.dp))
                if (id == "recurrence") Icon(Lucide.Repeat, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
                Text(shown, style = rnText(13, if (overdue) 600 else 500), color = if (overdue) c.danger else c.text)
            }
        }
        val add = t("taskEdit.scheduling")
        TaskChip(add, !locked, "task-chip-add-schedule", { openSchedule(null) }) {
            Icon(Lucide.Plus, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
            if (scheduled.isEmpty()) Text(add, style = rnText(13, 500), color = c.secondaryText)
        }
    }
    if (chipped.isNotEmpty()) FlowRow(Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("task-chips-values"), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (id in chipped) Box {
            val value = editorRowValue(editor, id)
            val icon = when (id) {
                "priority" -> Lucide.Flag
                "energyLevel" -> ENERGY_ICONS[editor.text(id)] ?: Lucide.BatteryMedium
                else -> Lucide.Hourglass
            }
            val tint = if (id == "priority") theme.priority(editor.text(id)) ?: c.secondaryText else c.secondaryText
            TaskChip(rowSemantics(editorRowLabel(id), value, ""), !locked, "task-chip-$id", { onRowMenu(id) }) {
                Icon(icon, null, tint = tint, modifier = Modifier.size(14.dp))
                Text(value.text, style = rnText(13, 500), color = c.text)
            }
            AnchoredMenu(expanded = rowMenu == id, onDismissRequest = { onRowMenu(null) }, containerColor = c.cardBg) {
                FieldMenuItems(model, editor, id) { onRowMenu(null) }
            }
        }
    }
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TokenSheet(model: InboxViewModel, editor: TaskEditor, fields: List<String>, locked: Boolean, follow: (JSONObject) -> Unit,
                       typed: (String) -> String, onTyped: (String, String) -> Unit, dismiss: () -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    val finish = {
        for (field in fields) typed(field).takeIf { it.isNotBlank() }?.let { word ->
            val (draft, rest) = typedEdit(typedTokens(word, editor.input(field), suggestions[field]), "$word,", if (field == "contexts") '@' else '#')
            onTyped(field, rest)
            editInput(field, draft)
        }
        dismiss()
    }
    EditorSheet(finish) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 20.dp).padding(bottom = 24.dp)
            .semantics { testTagsAsResourceId = true }.testTag("editor-sheet-$TOKEN_SHEET")) {
            Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(t("taskEdit.contextsAndTags"), style = rnText(16, 700), color = c.text, modifier = Modifier.weight(1f).semantics { heading() })
                Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = finish)
                    .testTag("editor-sheet-done").padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                    Text(t("common.done"), style = rnText(14, 700), color = c.tint)
                }
            }
            for (field in fields) TokenField(model, editor, field, locked, follow, typed(field)) { onTyped(field, it) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScheduleSheet(model: InboxViewModel, editor: TaskEditor, fields: List<String>, open: String?, locked: Boolean, onOpen: (String?) -> Unit,
                          openPicker: (String) -> Unit, pickDate: (String) -> Unit, pickTime: (String) -> Unit, follow: (JSONObject) -> Unit,
                          dismiss: () -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    EditorSheet(dismiss) {
        Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = 20.dp)
            .semantics { testTagsAsResourceId = true }.testTag("editor-sheet-$SCHEDULE_SHEET")) {
            Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(t("taskEdit.scheduling"), style = rnText(16, 700), color = c.text, modifier = Modifier.weight(1f).semantics { heading() })
                Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = dismiss)
                    .testTag("editor-sheet-done").padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                    Text(t("common.done"), style = rnText(14, 700), color = c.tint)
                }
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                for (id in fields) {
                    ScheduleRow(model, editor, id, open == id) { onOpen(if (open == id) null else id) }
                    if (open == id) EditorField(model, editor, id, locked, openPicker, pickDate, pickTime, {}, follow)
                    HorizontalDivider(thickness = Dp.Hairline, color = c.border)
                }
                editor.view.sections.firstOrNull { it.id == "scheduling" }?.help?.let { help ->
                    var helpOpen by rememberSaveable(editor.id, "scheduleHelp") { mutableStateOf(false) }
                    val state = t(if (helpOpen) "markdown.collapse" else "markdown.expand")
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { helpOpen = !helpOpen }
                        .semantics { stateDescription = state }.testTag("schedule-help"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Lucide.CircleHelp, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                        Text(help.getString("label"), style = rnText(14, 400), color = c.secondaryText)
                    }
                    if (helpOpen) ContextualHelpBody(editor.id, "scheduling", help)
                }
            }
        }
    }
}


@Composable
private fun ScheduleRow(model: InboxViewModel, editor: TaskEditor, id: String, open: Boolean, toggle: () -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    val label = editorRowLabel(id)
    val value = editorRowValue(editor, id)
    val overdue = value.tone == "danger"
    val spoken = rowSemantics(label, value, t("agenda.overdue"))
    val state = t(if (open) "markdown.collapse" else "markdown.expand")
    val color = when (value.tone) { "danger" -> c.danger; "placeholder" -> c.secondaryText; else -> c.text }
    val stacked = rowStacks(LocalDensity.current.fontScale)
    val heading = @Composable {
        Icon(editorRowIcon(id), null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
        Text(label, style = rnText(14, if (open) 600 else 400), color = if (open) c.text else c.secondaryText)
    }
    val shown = @Composable { modifier: Modifier, arrangement: Arrangement.Horizontal ->
        Row(modifier, horizontalArrangement = arrangement, verticalAlignment = Alignment.CenterVertically) {
            if (overdue) {
                Icon(Lucide.TriangleAlert, null, tint = c.danger, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
            }
            Text(value.text, style = rnText(14, if (overdue) 600 else 400), color = color, textAlign = if (stacked) TextAlign.Start else TextAlign.End)
        }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = toggle).clearAndSetSemantics {
        contentDescription = spoken
        stateDescription = state
        role = Role.Button
        testTag = "schedule-row-$id"
        onClick { toggle(); true }
    }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (stacked) Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) { heading() }
            shown(Modifier, Arrangement.Start)
        } else {
            heading()
            shown(Modifier.weight(1f), Arrangement.End)
        }
        Icon(if (open) Lucide.ChevronDown else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun QuickDateChips(fieldLabel: String, chips: List<QuickDate>, enabled: Boolean, minHeight: Int = 34, choose: (String) -> Unit) {
    val c = LocalTheme.current.colors
    FlowRow(Modifier.padding(top = 8.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (chip in chips) {
            val shape = RoundedCornerShape(999.dp)
            Box(Modifier.weight(1f).widthIn(min = 92.dp).heightIn(min = minHeight.dp).clip(shape).background(if (chip.selected) c.tint else c.filterBg)
                .rnBorder(1.dp, if (chip.selected) c.tint else c.border, shape)
                .semantics { contentDescription = "$fieldLabel: ${chip.label}" }
                .selectable(selected = chip.selected, enabled = enabled, role = Role.RadioButton) { choose(chip.value) }
                .padding(horizontal = 10.dp, vertical = 7.dp), contentAlignment = Alignment.Center) {
                Text(chip.label, style = rnText(12, 600), color = if (chip.selected) c.onTint else c.secondaryText, textAlign = TextAlign.Center, maxLines = 2)
            }
        }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RelativeStart(model: InboxViewModel, editor: TaskEditor, state: JSONObject, locked: Boolean) = with(model) {
    val c = LocalTheme.current.colors
    val active = state.getBoolean("active")
    val amount = state.getInt("amount")
    val unit = state.getString("unit")
    Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Chip(!active, !locked, t("taskEdit.startModeAbsolute"), { editFields(mapOf("relativeStartOffset" to null)) }) { color ->
            Text(t("taskEdit.startModeAbsolute"), style = rnText(14, 400), color = color)
        }
        Chip(active, !locked, t("taskEdit.startModeRelative"), { relativeStart(null, null) }) { color ->
            Text(t("taskEdit.startModeRelative"), style = rnText(14, 400), color = color)
        }
    }
    if (active) {
        Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.widthIn(min = 74.dp, max = 74.dp)) { TypedInput("$amount", t("taskEdit.relativeStartAmount"), !locked, editor.pendingFor(RELATIVE_AMOUNT)) { relativeStart(it, null) } }
            Text(t("taskEdit.relativeStartBeforeDue"), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.padding(start = 8.dp))
        }
        FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (option in state.getJSONArray("units").objects()) {
                val value = option.getString("unit")
                val unitLabel = option.getString("label")
                Chip(value == unit, !locked, unitLabel, { relativeStart(null, value) }) { color ->
                    Text(unitLabel, style = rnText(14, 400), color = color)
                }
            }
        }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Reminders(model: InboxViewModel, editor: TaskEditor, locked: Boolean) = with(model) {
    val c = LocalTheme.current.colors
    val reminders = editor.view.fields.reminders
    if (reminders.getBoolean("showSkip")) {
        Text(reminders.getString("policyLabel"), style = rnText(13, 600), color = c.text, modifier = Modifier.padding(top = 8.dp))
        FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (option in reminders.getJSONArray("policyOptions").objects()) {
                val label = option.getString("label")
                Chip(option.getBoolean("selected"), !locked, label, {
                    editFields(mapOf("reminderPolicy" to option.getString("value")))
                }) { color -> Text(label, style = rnText(14, 400), color = color) }
            }
        }
        Text(reminders.getString("hint"), style = rnText(12, 400, 16), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
        if (!reminders.isNull("disabledHint")) Text(reminders.getString("disabledHint"), style = rnText(12, 400, 16), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
    }
    reminders.optJSONObject("startAdvance")?.let { start ->
        var startExpanded by rememberSaveable(editor.id) { mutableStateOf(false) }
        val enabled = start.getBoolean("enabled")
        val label = start.getString("label")
        TextButton(enabled = !locked && enabled, onClick = { startExpanded = !startExpanded }) {
            Text("$label: ${start.getString("valueLabel")}", style = rnText(13, 600))
        }
        if (!start.isNull("hint")) Text(start.getString("hint"), style = rnText(12, 400, 16), color = c.secondaryText)
        if (enabled && startExpanded) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (option in start.getJSONArray("options").objects()) {
                val text = option.getString("label")
                Chip(option.getBoolean("selected"), !locked, text, {
                    editFields(mapOf("startReminderLeadMinutes" to option.getInt("value")))
                    startExpanded = false
                }) { color -> Text(text, style = rnText(14, 400), color = color) }
            }
        }
    }
    if (!reminders.getBoolean("showDueAdvance")) return
    if (!reminders.getBoolean("showSkip") && editor.text("dueDate").isEmpty() && ((editor.value("dueReminderLeadMinutes") as? Number)?.toInt() ?: 0) == 0) return
    var advanceExpanded by rememberSaveable(editor.id) { mutableStateOf(false) }
    val advanceEnabled = reminders.getBoolean("showAdvance")
    val advanceLabel = reminders.getString("advanceLabel")
    val advanceValue = reminders.getString("advanceValueLabel")
    TextButton(enabled = !locked && advanceEnabled, onClick = { advanceExpanded = !advanceExpanded }) {
        Text("$advanceLabel: $advanceValue", style = rnText(13, 600))
    }
    if (!reminders.isNull("advanceHint")) Text(reminders.getString("advanceHint"), style = rnText(12, 400, 16), color = c.secondaryText)
    if (advanceEnabled && advanceExpanded) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (option in reminders.getJSONArray("advanceOptions").objects()) {
            val text = option.getString("label")
            Chip(option.getBoolean("selected"), !locked, text, {
                editFields(mapOf("dueReminderLeadMinutes" to option.getInt("value")))
                advanceExpanded = false
            }) { color -> Text(text, style = rnText(14, 400), color = color) }
        }
    }
    if (!reminders.getBoolean("showRepeat")) return
    var expanded by rememberSaveable(editor.id) { mutableStateOf(false) }
    val options = reminders.getJSONArray("repeatOptions").objects()
    val on = options.any { it.getBoolean("selected") && !it.isNull("value") }
    val label = reminders.getString("repeatLabel")
    val value = reminders.getString("repeatValueLabel")
    val shape = RoundedCornerShape(10.dp)
    Row(Modifier.padding(top = 8.dp).fillMaxWidth().clip(shape).background(if (on) c.filterBg else c.cardBg)
        .rnBorder(1.dp, if (expanded || on) c.tint else c.border, shape)
        .clickable(enabled = !locked, role = Role.Button) { expanded = !expanded }.semantics { contentDescription = "$label: $value" }
        .padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = rnText(13, 600), color = c.text, modifier = Modifier.weight(1f), maxLines = 1)
        Text(value, style = rnText(13, 400), color = if (on) c.tint else c.secondaryText, maxLines = 1)
    }
    if (expanded) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (option in options) {
            val text = option.getString("label")
            Chip(option.getBoolean("selected"), !locked, text, {
                editFields(mapOf("repeatReminderMinutes" to (if (option.isNull("value")) null else option.getInt("value"))))
                expanded = false
            }) { color -> Text(text, style = rnText(14, 400), color = color) }
        }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RecurrenceField(model: InboxViewModel, editor: TaskEditor, locked: Boolean, pickDate: (String) -> Unit, openPicker: (String) -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    val rule = editor.text("recurrence")
    val details = editor.view.fields.recurrence
    val edit = { recurrence: JSONObject -> editDraft(recurrenceEdit(recurrence)) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((value, key) in editor.view.recurrences) {

            Chip(rule == value, !locked, "${t("taskEdit.recurrenceLabel")}: ${t(key)}", {
                if (value != rule) edit(JSONObject().put("kind", "rule").put("rule", value))
            }) { color -> Text(t(key), style = rnText(14, 400), color = color) }
        }
    }
    if (rule.isEmpty()) return
    val unit = when (rule) { "daily" -> "recurrence.dayUnit"; "weekly" -> "recurrence.weekUnit"; "monthly" -> "recurrence.monthUnit"; else -> "recurrence.yearUnit" }
    Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(t("recurrence.repeatEvery"), style = rnText(13, 600), color = c.secondaryText)
        Box(Modifier.padding(horizontal = 8.dp).widthIn(min = 64.dp, max = 80.dp)) {
            TypedInput("${details.getInt("interval")}", t("recurrence.repeatEvery"), !locked, editor.pendingFor("interval")) {
                editDraft(recurrenceEdit(JSONObject().put("kind", "interval").put("text", it)), "interval")
            }
        }
        Text(t(unit), style = rnText(13, 600), color = c.secondaryText)
    }
    if (rule == "weekly") Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (day in details.getJSONArray("weekdays").objects()) {
            val on = day.getBoolean("selected")
            val short = day.getString("label")
            val long = day.getString("longLabel")
            Box(Modifier.weight(1f, fill = false).widthIn(max = 44.dp).aspectRatio(1f).clip(CircleShape).background(if (on) c.tint else c.cardBg).rnBorder(1.dp, if (on) c.tint else c.border, CircleShape)
                .semantics { contentDescription = long }
                .toggleable(value = on, enabled = !locked, role = Role.Checkbox) { edit(JSONObject().put("kind", "weekday").put("day", day.getString("day"))) },
                contentAlignment = Alignment.Center) {
                Text(short, style = rnText(12, 600), color = if (on) c.onTint else c.text)
            }
        }
    }
    if (rule == "monthly") Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val custom = editor.view.monthlyPattern == "custom"
        Chip(!custom, !locked, t("recurrence.monthlyOnDay"), { edit(JSONObject().put("kind", "monthlyOnDay")) }) { color ->
            Text(t("recurrence.monthlyOnDay"), style = rnText(14, 400), color = color)
        }

        Chip(custom, !locked, t("recurrence.custom"), { openPicker(MONTHLY_CUSTOM) }) { color -> Text(t("recurrence.custom"), style = rnText(14, 400), color = color) }
    }
    val monthLimit = details.getJSONObject("monthLimit")
    if (monthLimit.getBoolean("shown")) {
        val limited = monthLimit.getBoolean("enabled")
        var lastMonthHint by remember(limited) { mutableStateOf(false) }
        Row(Modifier.padding(top = 8.dp)) {
            Chip(limited, !locked, t("recurrence.onlyInMonths"), { edit(monthLimitToggle(limited)) }, toggle = true) { color ->
                Text(t("recurrence.onlyInMonths"), style = rnText(14, 400), color = color)
            }
        }
        if (limited) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (month in monthLimit.getJSONArray("months").objects()) {
                Chip(month.getBoolean("selected"), !locked, month.getString("longLabel"), {
                    lastMonthHint = month.getBoolean("lastChosen")
                    monthTap(month)?.let(edit)
                }, toggle = true) { color -> Text(month.getString("label"), style = rnText(14, 400), color = color) }
            }
        }
        if (limited && lastMonthHint) Text(t("recurrence.lastMonthHint"), style = rnText(12, 400), color = c.secondaryText, modifier = Modifier.padding(top = 6.dp))
    }
    Text(t("recurrence.endsLabel"), style = rnText(13, 600), color = c.secondaryText, modifier = Modifier.padding(top = 8.dp))
    val ends = details.getString("ends")
    FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((mode, key) in listOf("never" to "recurrence.endsNever", "until" to "recurrence.endsOnDate", "count" to "recurrence.endsAfterCount")) {
            Chip(ends == mode, !locked, t(key), {
                edit(JSONObject().put("kind", "ends").put("ends", mode))
                if (mode == "until") pickDate("until")
            }) { color -> Text(t(key), style = rnText(14, 400), color = color) }
        }
    }
    if (ends == "until") Box(Modifier.padding(top = 8.dp)) {
        DateButton(details.getString("untilLabel"), t("recurrence.endsOnDate"), !locked, Modifier.fillMaxWidth()) { pickDate("until") }
    }
    if (ends == "count") Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.widthIn(min = 64.dp, max = 80.dp)) {
            TypedInput("${details.getInt("count")}", t("recurrence.endsAfterCount"), !locked, editor.pendingFor("count")) {
                editDraft(recurrenceEdit(JSONObject().put("kind", "count").put("text", it)), "count")
            }
        }
        Text(t("recurrence.occurrenceUnit"), style = rnText(13, 600), color = c.secondaryText, modifier = Modifier.padding(start = 8.dp))
    }
    val fluid = editor.text("recurrenceStrategy") == "fluid"
    Row(Modifier.padding(top = 8.dp)) {
        Chip(fluid, !locked, t("recurrence.afterCompletion"), { edit(JSONObject().put("kind", "strategy")) }, toggle = true) { color ->
            Text(t("recurrence.afterCompletion"), style = rnText(14, 400), color = color)
        }
    }
    val future = editor.flag("showFutureRecurrence")
    SwitchRow(t("recurrence.showFutureInCalendar"), t("recurrence.showFutureInCalendarHint"), future, !locked) {
        editFields(mapOf("showFutureRecurrence" to !future))
    }
}


internal fun settledInput(text: String, drawn: String, core: String, coreChanged: Boolean, pending: Boolean, typing: Boolean): String =
    if (pending || text != drawn || (typing && !coreChanged)) text else core


@Composable
private fun TypedInput(coreValue: String, description: String, enabled: Boolean, pending: Boolean, number: Boolean = true, send: (String) -> Unit) {


    var text by remember { mutableStateOf(coreValue) }
    var seen by remember { mutableStateOf(coreValue) }
    var typing by remember { mutableStateOf(false) }
    val drawn = text
    LaunchedEffect(coreValue, pending, typing) {
        text = settledInput(text, drawn, coreValue, coreValue != seen, pending, typing)
        seen = coreValue
    }
    EditorInput(text, { typing = true; text = it; send(it) }, null, enabled, singleLine = true, description = description, blurred = { typing = false }, number = number)
}


@Composable
private fun SmallTextButton(text: String, description: String, enabled: Boolean, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(8.dp)
    Box(Modifier.padding(start = 8.dp).heightIn(min = 44.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .semantics { contentDescription = description }, contentAlignment = Alignment.Center) {
        Box(Modifier.clip(shape).background(c.filterBg).rnBorder(1.dp, c.border, shape).padding(horizontal = 10.dp, vertical = 8.dp)) {
            Text(text, style = rnText(12, 600), color = c.secondaryText)
        }
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SomedaySections(model: InboxViewModel, editor: TaskEditor, locked: Boolean) = with(model) {
    val current = draftValue(editor.edited["viewSectionIds"] ?: "null").toString()
    FormGroup {
        Text(t("viewSections.somedaySection").uppercase(), style = rnText(14, 400), color = LocalTheme.current.colors.secondaryText,
            modifier = Modifier.padding(bottom = 8.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (choice in editor.view.somedaySections) {

                val selected = if (editor.edited.containsKey("viewSectionIds")) draftValue(choice.viewSectionIds).toString() == current else choice.selected
                Chip(selected, !locked, choice.title, { editFields(mapOf("viewSectionIds" to draftValue(choice.viewSectionIds))) }) { color ->
                    Text(choice.title, style = rnText(14, 400), color = color)
                }
            }
        }
    }
}


@Composable
private fun MoreFieldsHeading(editorId: String, section: EditorSection) {
    val c = LocalTheme.current.colors
    var helpOpen by rememberSaveable(editorId, section.id, "help") { mutableStateOf(false) }
    val title = t(section.titleKey!!)
    Row(Modifier.fillMaxWidth().padding(top = 8.dp).heightIn(min = 40.dp).semantics { heading() }, verticalAlignment = Alignment.CenterVertically) {
        Text(title.uppercase(), style = rnText(12, 700, letterSpacing = 0.6f), color = c.secondaryText, modifier = Modifier.weight(1f, fill = false))
        section.help?.let { help ->
            Box(Modifier.size(40.dp).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { helpOpen = !helpOpen }
                .semantics { contentDescription = help.getString("label"); stateDescription = t(if (helpOpen) "markdown.collapse" else "markdown.expand") }
                .testTag("contextual-help-${section.id}"), contentAlignment = Alignment.Center) {
                Icon(Lucide.CircleHelp, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
            }
        }
    }
    section.help?.let { if (helpOpen) ContextualHelpBody(editorId, section.id, it) }
}


@Composable
private fun ContextualHelpBody(editorId: String, sectionId: String, help: JSONObject) {
    val c = LocalTheme.current.colors
    val context = LocalContext.current
    var failed by rememberSaveable(editorId, sectionId, "helpError") { mutableStateOf(false) }
    Column(Modifier.padding(bottom = 8.dp).testTag("contextual-help-body-$sectionId")) {
        Text(help.getString("body"), style = rnText(14, 400, 21), color = c.secondaryText)
        val openGuide = { failed = runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, help.getString("guideUrl").toUri())) }.isFailure }
        Row(Modifier.heightIn(min = 44.dp).clickable(onClick = openGuide), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(guideLink(help.getString("readGuide"), c.tint, openGuide), style = rnText(14, 400), color = c.tint)
            Icon(HelpExternalLink, null, tint = c.tint, modifier = Modifier.size(14.dp))
        }
        if (failed) Text(help.getString("guideError"), style = rnText(14, 400), color = c.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}


private val HelpExternalLink = lucide("ExternalLink", "M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6")

@Composable
private fun MoreFieldsRow(count: Int, open: Boolean, toggle: () -> Unit) {
    val c = LocalTheme.current.colors
    val label = t("taskEdit.moreFields").replace("{{count}}", count.toString())
    Row(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 8.dp).heightIn(min = 48.dp).rnBorderTop(c.border)
        .clickable(role = Role.Button, onClickLabel = t(if (open) "markdown.collapse" else "markdown.expand"), onClick = toggle)
        .semantics { stateDescription = t(if (open) "markdown.collapse" else "markdown.expand") }.testTag("task-more-fields"),
        verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = rnText(15, 600), color = c.tint, modifier = Modifier.weight(1f))
        Icon(if (open) Lucide.ChevronDown else Lucide.ChevronRight, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
    }
}


@Composable
internal fun FormGroup(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth().padding(bottom = 16.dp), content = content)


@Composable
internal fun FieldHeading(icon: ImageVector, label: String, modifier: Modifier = Modifier, bottom: Int = 8) {
    val c = LocalTheme.current.colors
    Row(modifier.padding(bottom = bottom.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
        Text(label.uppercase(), style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.padding(start = 6.dp))
    }
}


private val LocalFormViewport = compositionLocalOf { 0 }


internal fun focusRevealBottom(fieldHeight: Int, viewport: Int): Float = minOf(fieldHeight.toFloat(), viewport * 0.4f) + viewport * 0.18f


@Composable
private fun DescriptionPreview(model: InboxViewModel, editor: TaskEditor, follow: (JSONObject) -> Unit, modifier: Modifier) = with(model) {
    val c = LocalTheme.current.colors
    val view = taskView?.takeIf { it.getString("id") == editor.id }
    val shape = RoundedCornerShape(10.dp)
    Box(modifier.heightIn(min = 44.dp).clip(shape).background(c.filterBg).rnBorder(1.dp, c.border, shape).padding(12.dp).testTag("task-description-preview")) {
        val blocks = view?.menuObjects("rows")?.firstOrNull { it.getString("type") == "description" }?.menuObjects("blocks").orEmpty()
        view?.let { MarkdownBlocks(blocks, it.getJSONObject("markdownLabels"), follow, noteImages(it)) }
    }
}


@Composable
private fun DescriptionAtRest(model: InboxViewModel, editor: TaskEditor, locked: Boolean, follow: (JSONObject) -> Unit, write: () -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    val note = editor.text("description")
    val view = taskView?.takeIf { it.getString("id") == editor.id && taskViewNote == note }
    val blocks = view?.menuObjects("rows")?.firstOrNull { it.getString("type") == "description" }?.menuObjects("blocks")
    val label = t("taskEdit.descriptionLabel")
    Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(enabled = !locked, onClickLabel = t("markdown.edit"), role = Role.Button, onClick = write)
        .semantics { contentDescription = label }.testTag("task-description-preview"), contentAlignment = Alignment.CenterStart) {
        when {
            note.isBlank() -> Text(t("taskEdit.descriptionPlaceholder"), style = rnText(16, 400), color = c.secondaryText)
            view != null && blocks != null -> MarkdownBlocks(blocks, view.getJSONObject("markdownLabels"), follow, noteImages(view))
            else -> Text(note, style = rnText(14, 400, 20), color = c.text)
        }
    }
}


@Composable
private fun DescriptionFullscreen(model: InboxViewModel, editor: TaskEditor, locked: Boolean, follow: (JSONObject) -> Unit, close: () -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    var editing by rememberSaveable(editor.id) { mutableStateOf(true) }
    val title = editor.text("title").trim().ifEmpty { t("taskEdit.descriptionLabel") }
    MindwtrDialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Column(Modifier.fullscreenDialog(c.bg).semantics { testTagsAsResourceId = true }.testTag("task-description-fullscreen")) {
            Box(Modifier.fillMaxWidth().heightIn(min = 56.dp).hairline(c.border, top = false).padding(horizontal = 16.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
                val collapse = t("markdown.collapse")
                Box(Modifier.align(Alignment.CenterStart).size(44.dp).clickable(role = Role.Button, onClick = close).semantics { contentDescription = collapse },
                    contentAlignment = Alignment.Center) { Icon(Ionicons.Close, null, tint = c.text, modifier = Modifier.size(24.dp)) }
                Text(title, style = rnText(15, 600), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 60.dp).semantics { heading() })
                val modeLabel = t(if (editing) "markdown.preview" else "markdown.edit")
                val shape = RoundedCornerShape(8.dp)
                Box(Modifier.align(Alignment.CenterEnd).size(40.dp, 34.dp).clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
                    .clickable(role = Role.Button) { editing = !editing }.semantics { contentDescription = modeLabel },
                    contentAlignment = Alignment.Center) { Icon(if (editing) Lucide.Eye else Lucide.Pencil, null, tint = c.tint, modifier = Modifier.size(18.dp)) }
            }

            val draft = remember(editor.id) { MarkdownDraft(editor.text("description")) }
            draft.sync(editor.text("description"))
            val store = { text: String -> editText("description", text) }
            if (editing) Box(Modifier.weight(1f).padding(16.dp)) {
                val shape = RoundedCornerShape(10.dp)
                NotePasteScope(model, editor.id) { paste ->
                    MarkdownInput(draft, store, !locked, t("taskEdit.descriptionPlaceholder"), t("taskEdit.descriptionLabel"),
                        rnText(16, 400).copy(color = if (!locked) c.text else c.secondaryText), Modifier.fillMaxWidth().heightIn(min = 240.dp),
                        { field -> Box(Modifier.fillMaxWidth().heightIn(min = 240.dp).clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape).padding(12.dp)) { field() } },
                        assist = rememberMarkdownAssist(model, pairs = true, editor.id), paste = paste)
                }
            } else Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp)) {
                DescriptionPreview(model, editor, follow, Modifier.fillMaxWidth().heightIn(min = 120.dp))
            }
            if (editing) MarkdownToolbar(model, draft, store)
        }
    }
}


@Composable
private fun TokenInput(value: String, onChange: (String) -> Unit, placeholder: String, enabled: Boolean, singleLine: Boolean = true,
                       description: String, tag: String, commit: () -> Unit, trailing: @Composable () -> Unit) {
    val c = LocalTheme.current.colors
    val focusManager = LocalFocusManager.current
    val shape = RoundedCornerShape(10.dp)
    val reveal = remember { BringIntoViewRequester() }
    val viewport = LocalFormViewport.current
    var focused by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    LaunchedEffect(focused, viewport) {
        if (focused && viewport > 0) reveal.bringIntoView(Rect(0f, 0f, size.width.toFloat(), focusRevealBottom(size.height, viewport)))
    }
    var field by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    if (field.text != value) field = TextFieldValue(value, TextRange(value.length))
    val focus = remember { FocusRequester() }
    Row(
        Modifier.bringIntoViewRequester(reveal).onSizeChanged { size = it }
            .fillMaxWidth().heightIn(min = 44.dp).clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicTextField(field, { typed ->
            field = typed
            if (typed.text != value) onChange(typed.text)
        }, enabled = enabled, singleLine = singleLine, textStyle = rnText(16, 400).copy(color = if (enabled) c.text else c.secondaryText),
            cursorBrush = SolidColor(c.tint),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { focusManager.clearFocus() }),
            modifier = Modifier.weight(1f).keepsFocus(tag, enabled, focus, field.selection, field.text.length) { field = field.copy(selection = it) }
                .onFocusChanged { if (focused && !it.isFocused) commit(); focused = it.isFocused }
                .testTag(tag).semantics { contentDescription = description },
            decorationBox = { inner ->
                Box(Modifier.padding(start = 12.dp, end = 4.dp, top = 11.dp, bottom = 11.dp)) {
                    if (value.isEmpty()) Text(placeholder, style = rnText(16, 400), color = c.secondaryText)
                    inner()
                }
            })
        trailing()
    }
}

@Composable
private fun EditorInput(value: String, onChange: (String) -> Unit, placeholder: String?, enabled: Boolean, singleLine: Boolean = false,
                        minHeight: Int = 0, description: String? = null, tag: String? = null, commit: (() -> Unit)? = null, number: Boolean = false,
                        assist: MarkdownAssist? = null, paste: NotePaste? = null, plain: Boolean = false, autoFocus: Boolean = false,
                        blurred: (() -> Unit)? = null) {
    val c = LocalTheme.current.colors
    val focusManager = LocalFocusManager.current
    val shape = RoundedCornerShape(10.dp)
    val focus = remember { FocusRequester() }
    val kept = LocalFieldFocus.current
    LaunchedEffect(autoFocus) { if (autoFocus && kept?.field != (description ?: tag)) focus.requestFocus() }


    val reveal = remember { BringIntoViewRequester() }
    val viewport = LocalFormViewport.current
    var focused by remember { mutableStateOf(false) }
    var wasFocused by remember { mutableStateOf(false) }
    LaunchedEffect(focused) {
        if (wasFocused && !focused) blurred?.invoke()
        wasFocused = focused
    }
    var size by remember { mutableStateOf(IntSize.Zero) }
    LaunchedEffect(focused, viewport) {
        if (focused && viewport > 0) reveal.bringIntoView(Rect(0f, 0f, size.width.toFloat(), focusRevealBottom(size.height, viewport)))
    }


    var field by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    if (field.text != value) field = TextFieldValue(value, TextRange(value.length))
    val rewrite = { next: TextFieldValue -> field = next; onChange(next.text) }
    assist?.let { MarkdownReferenceList(it, field, focused, rewrite) }
    BasicTextField(field, { pasted ->
        val typed = paste?.typed(pasted, { field }, rewrite) ?: pasted
        val before = field
        field = typed
        if (typed.text != value) onChange(typed.text)
        assist?.changed(before, typed, { field }, rewrite)
    }, enabled = enabled, singleLine = singleLine,
        textStyle = (if (plain) rnText(18, 700, 24) else rnText(16, 400)).copy(color = if (enabled) c.text else c.secondaryText),
        onTextLayout = { assist?.textLayout?.invoke(it) },
        cursorBrush = SolidColor(c.tint),
        keyboardOptions = KeyboardOptions(keyboardType = if (number) KeyboardType.Number else KeyboardType.Unspecified,
            imeAction = if (commit != null) ImeAction.Done else ImeAction.Unspecified),
        keyboardActions = KeyboardActions(onDone = { focusManager.clearFocus() }),
        modifier = Modifier.bringIntoViewRequester(reveal).onSizeChanged { size = it }
            .keepsFocus(description ?: tag, enabled, focus, field.selection, field.text.length) { field = field.copy(selection = it) }
            .onFocusChanged { if (focused && !it.isFocused) commit?.invoke(); focused = it.isFocused }.fillMaxWidth().heightIn(min = minHeight.dp)
            .then(if (plain) Modifier else Modifier.clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape))
            .then(if (tag != null) Modifier.testTag(tag) else Modifier)
            .then(if (description != null) Modifier.semantics { contentDescription = description } else Modifier),
        decorationBox = { inner ->
            Box(Modifier.padding(if (plain) 0.dp else 12.dp).then(if (plain) Modifier.heightIn(min = 44.dp) else Modifier).then(assist?.textBox ?: Modifier),
                contentAlignment = if (plain) Alignment.CenterStart else Alignment.TopStart) {
                if (value.isEmpty() && placeholder != null) Text(placeholder, style = rnText(16, 400), color = c.secondaryText)
                inner()
            }
        })
}


@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Chip(active: Boolean, enabled: Boolean, description: String, onClick: () -> Unit, modifier: Modifier = Modifier,
                 shape: RoundedCornerShape = RoundedCornerShape(16.dp), compact: Boolean = false, horizontal: Int = if (compact) 10 else 12,
                 toggle: Boolean = false, longPress: Pair<String, () -> Unit>? = null, content: @Composable (androidx.compose.ui.graphics.Color) -> Unit) {
    val c = LocalTheme.current.colors
    Row(modifier.fade(if (enabled || active) 1f else 0.6f).heightIn(min = 44.dp).clip(shape).background(if (active) c.tint else c.filterBg).rnBorder(1.dp, if (active) c.tint else c.border, shape)

        .semantics { contentDescription = description }
        .then(if (toggle && longPress != null) Modifier.semantics { selected = active }.combinedClickable(enabled = enabled, role = Role.Button,
                onLongClickLabel = longPress.first, onLongClick = longPress.second, onClick = onClick)
            else if (toggle) Modifier.toggleable(value = active, enabled = enabled, role = Role.Button, onValueChange = { onClick() })

            else if (longPress != null) Modifier.semantics { selected = active }.combinedClickable(enabled = enabled, role = Role.RadioButton,
                onLongClickLabel = longPress.first, onLongClick = longPress.second, onClick = onClick)
            else Modifier.selectable(selected = active, enabled = enabled, role = Role.RadioButton, onClick = onClick))
        .padding(horizontal = horizontal.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = if (compact) Arrangement.Center else Arrangement.Start) {
        content(if (active) c.onTint else c.secondaryText)
    }
}

@Composable
private fun DateButton(text: String, label: String, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(10.dp)
    Box(modifier.clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .semantics { contentDescription = "$label: $text" }.padding(12.dp)) {
        Text(text, style = rnText(14, 400), color = c.text)
    }
}


@Composable
private fun SmallButton(icon: ImageVector, description: String, enabled: Boolean, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(8.dp)
    Box(Modifier.padding(start = 8.dp).size(44.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .semantics { contentDescription = description }, contentAlignment = Alignment.Center) {
        Box(Modifier.clip(shape).background(c.filterBg).rnBorder(1.dp, c.border, shape).padding(horizontal = 10.dp, vertical = 8.dp)) {
            Icon(icon, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
        }
    }
}


@Composable
internal fun SwitchRow(label: String, hint: String, on: Boolean, enabled: Boolean, onToggle: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(10.dp)
    Column(Modifier.padding(top = 8.dp).fillMaxWidth().clip(shape).background(if (on) c.filterBg else c.cardBg).rnBorder(1.dp, if (on) c.tint else c.border, shape)
        .toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = { onToggle() }).padding(12.dp)) {
        Text(label, style = rnText(13, 600), color = c.text)
        Text(hint, style = rnText(12, 400, 16), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
    }
}


@Composable
private fun SuggestionMenu(matches: List<Pair<String, String>>, enabled: Boolean, choose: (String) -> Unit) {
    val theme = LocalTheme.current
    val c = theme.colors
    val shape = RoundedCornerShape(10.dp)

    val reveal = remember { BringIntoViewRequester() }
    LaunchedEffect(matches) { reveal.bringIntoView() }
    Column(Modifier.bringIntoViewRequester(reveal).padding(top = 8.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)) {
        matches.forEachIndexed { index, (value, text) ->
            Text(value, style = rnText(14, 500), color = c.text, modifier = Modifier.fillMaxWidth()
                .clickable(enabled = enabled, role = Role.Button) { choose(text) }
                .then(if (index < matches.size - 1) Modifier.rnBorderBottom(theme.divider) else Modifier)
                .padding(horizontal = 12.dp, vertical = 10.dp))
        }
    }
}


@Composable
private fun WaitingPrompt(model: InboxViewModel, text: String, locked: Boolean) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    BackHandler { closeWaitingPrompt() }
    Box(Modifier.fillMaxSize().paneScrim(theme.pickerScrim).pointerInput(Unit) { detectTapGestures { closeWaitingPrompt() } }.dialogFrame().padding(20.dp),
        contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
            .pointerInput(Unit) { detectTapGestures { } }.padding(16.dp)) {
            val title = t("process.waitingFor")
            Text(title, style = rnText(16, 700), color = c.text, modifier = Modifier.padding(bottom = 12.dp).semantics { heading() })
            Text(t("process.waitingForDesc"), style = rnText(13, 600), color = c.secondaryText, modifier = Modifier.padding(bottom = 8.dp))
            EditorInput(text, model::editWaitingPrompt, t("taskEdit.assignedToPlaceholder"), !locked, singleLine = true, description = title, tag = "editor-waiting-for")
            val shown = suggestions[WAITING_PROMPT]?.takeIf { it.text == text }
            if (shown != null && shown.matches.isNotEmpty()) SuggestionMenu(shown.matches, !locked, model::editWaitingPrompt)
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.End) {
                for ((label, action, color) in listOf(Triple("common.cancel", model::closeWaitingPrompt, c.secondaryText), Triple("common.save", model::confirmWaiting, c.tint))) {
                    Box(Modifier.heightIn(min = 44.dp).clickable(enabled = !locked, role = Role.Button) { action() }.padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center) {
                        Text(t(label), style = rnText(14, 700), color = color)
                    }
                }
            }
        }
    }
}

const val MONTHLY_CUSTOM = "monthlyCustom"

internal val MONTH_GRID = (1..31).toList() + -1

internal val MONTHLY_ORDINALS = listOf("1", "2", "3", "4", "-1")

internal fun ordinalLabel(ordinal: String, t: (String) -> String) =
    t("recurrence.ordinal." + when (ordinal) { "-1" -> "last"; "2" -> "second"; "3" -> "third"; "4" -> "fourth"; else -> "first" })

internal fun monthLimitToggle(limited: Boolean): JSONObject = JSONObject().put("kind", "limitMonths").put("enabled", !limited)

internal fun monthTap(month: JSONObject): JSONObject? =
    if (month.getBoolean("lastChosen")) null else JSONObject().put("kind", "month").put("month", month.getInt("month"))

internal data class MonthlyCustom(val interval: Int, val mode: String, val ordinal: String, val weekday: String, val monthDays: List<Int>,
                                  val intervalText: String) {
    fun toggleDay(day: Int) = copy(monthDays = MONTH_GRID.filter { (it == day) != (it in monthDays) }.ifEmpty { monthDays })

    fun monthDaysLabel(t: (String) -> String): String {
        val numbered = t("recurrence.onDayOfMonth").replace("{day}", monthDays.filter { it != -1 }.joinToString(", "))
        return if (-1 !in monthDays) numbered else if (monthDays.size > 1) "$numbered + ${t("recurrence.lastDay")}" else t("recurrence.lastDay")
    }

    fun nthLabel(t: (String) -> String, dayName: (String) -> String) = t("recurrence.onNthWeekday").replace("{ordinal}", ordinalLabel(ordinal, t))
        .replace("{weekday}", if (weekday == "WEEKDAY") t("recurrence.weekdayMonFri") else dayName(weekday))

    private fun custom() = JSONObject().put("interval", interval).put("mode", mode).put("ordinal", ordinal).put("weekday", weekday)
        .put("monthDays", JSONArray(monthDays))

    fun edit(): JSONObject = JSONObject().put("kind", "monthlyCustom").put("custom", custom()).put("intervalText", intervalText)

    fun save() = custom().put("intervalText", intervalText).toString()

    companion object {
        fun of(core: JSONObject) = MonthlyCustom(core.getInt("interval"), core.getString("mode"), core.getString("ordinal"),
            core.getString("weekday"), core.getJSONArray("monthDays").let { days -> List(days.length()) { days.getInt(it) } },
            core.optString("intervalText", "${core.getInt("interval")}"))

        fun restore(text: String) = of(JSONObject(text))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MonthlyCustomDialog(model: InboxViewModel, editor: TaskEditor, locked: Boolean, dismiss: () -> Unit) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    val recurrence = editor.view.fields.recurrence
    var saved by rememberSaveable { mutableStateOf(MonthlyCustom.of(recurrence.getJSONObject("monthlyCustom")).save()) }
    val state = MonthlyCustom.restore(saved)
    val set = { next: MonthlyCustom -> saved = next.save() }
    val weekdays = recurrence.getJSONArray("weekdays").objects()
    BackHandler(onBack = dismiss)
    Box(Modifier.fillMaxSize().paneScrim(theme.pickerScrim).pointerInput(Unit) { detectTapGestures { dismiss() } }.paneImePadding().padding(20.dp)
        .semantics { testTagsAsResourceId = true }, contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
            .pointerInput(Unit) { detectTapGestures { } }.verticalScroll(rememberScrollState()).padding(16.dp).testTag("monthly-custom")) {
            Text(t("recurrence.customTitle"), style = rnText(16, 700), color = c.text, modifier = Modifier.padding(bottom = 12.dp).semantics { heading() })
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(t("recurrence.repeatEvery"), style = rnText(13, 600), color = c.secondaryText)
                Box(Modifier.widthIn(min = 64.dp, max = 80.dp)) {
                    EditorInput(state.intervalText, { set(state.copy(intervalText = it)) }, null, !locked, singleLine = true,
                        description = "${t("recurrence.repeatEvery")}, ${t("recurrence.monthUnit")}", tag = "monthly-custom-interval", number = true)
                }
                Text(t("recurrence.monthUnit"), style = rnText(13, 600), color = c.secondaryText)
            }
            Text(t("recurrence.onLabel"), style = rnText(13, 600), color = c.secondaryText, modifier = Modifier.padding(top = 12.dp))
            FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val dayName = { day: String -> weekdays.firstOrNull { it.getString("day") == day }?.getString("longLabel") ?: day }
                for ((mode, label) in listOf("date" to state.monthDaysLabel(::t), "lastDay" to t("recurrence.lastDay"), "nth" to state.nthLabel(::t, dayName))) {
                    Chip(state.mode == mode, !locked, label, { set(state.copy(mode = mode)) }, Modifier.testTag("monthly-custom-mode-$mode")) { color ->
                        Text(label, style = rnText(14, 400), color = color)
                    }
                }
            }
            if (state.mode == "nth") {
                FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (ordinal in MONTHLY_ORDINALS) {
                        val label = ordinalLabel(ordinal, ::t)
                        DialogButton(label, label, state.ordinal == ordinal, !locked, "monthly-custom-ordinal-$ordinal", Modifier.widthIn(min = 54.dp)) {
                            set(state.copy(ordinal = ordinal))
                        }
                    }
                }
                FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (day in weekdays) {
                        val code = day.getString("day")
                        DialogButton(day.getString("label"), day.getString("longLabel"), state.weekday == code, !locked, "monthly-custom-weekday-$code",
                            Modifier.size(44.dp)) { set(state.copy(weekday = code)) }
                    }
                    val monFri = t("recurrence.weekdayMonFri")
                    DialogButton(monFri, monFri, state.weekday == "WEEKDAY", !locked, "monthly-custom-weekday-WEEKDAY", Modifier.widthIn(min = 54.dp)) {
                        set(state.copy(weekday = "WEEKDAY"))
                    }
                }
            }
            if (state.mode == "date") Column(Modifier.padding(top = 10.dp)) {
                for (row in MONTH_GRID.chunked(7)) Row(Modifier.fillMaxWidth()) {
                    for (day in row) {
                        val on = day in state.monthDays
                        val description = if (day == -1) t("recurrence.lastDayOfMonth") else t("recurrence.onDayOfMonth").replace("{day}", "$day")
                        Box(Modifier.weight(1f).heightIn(min = 44.dp).selectable(on, enabled = !locked, role = Role.Button) { set(state.toggleDay(day)) }
                            .semantics { contentDescription = description }.testTag("monthly-custom-day-$day").padding(2.dp)) {
                            val cell = RoundedCornerShape(12.dp)
                            Box(Modifier.fillMaxWidth().heightIn(min = 40.dp).clip(cell).background(if (on) c.tint else c.cardBg).rnBorder(1.dp, if (on) c.tint else c.border, cell),
                                contentAlignment = Alignment.Center) {
                                Text(if (day == -1) t("recurrence.ordinal.last") else "$day", style = rnText(12, 600), color = if (on) c.onTint else c.text, maxLines = 1)
                            }
                        }
                    }
                    repeat(7 - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) {
                val save = { editDraft(recurrenceEdit(state.edit())); dismiss() }
                for ((label, action, color) in listOf(Triple("common.cancel", dismiss, c.secondaryText), Triple("common.save", save, c.tint))) {
                    Box(Modifier.heightIn(min = 44.dp).clickable(enabled = !locked || action == dismiss, role = Role.Button) { action() }
                        .testTag("monthly-custom-${label.substringAfter('.')}").padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                        Text(t(label), style = rnText(14, 700), color = color)
                    }
                }
            }
        }
    }
}

@Composable
private fun DialogButton(text: String, description: String, on: Boolean, enabled: Boolean, tag: String, modifier: Modifier, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    Box(modifier.heightIn(min = 44.dp).clip(CircleShape).background(if (on) c.tint else c.cardBg).rnBorder(1.dp, if (on) c.tint else c.border, CircleShape)
        .selectable(on, enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = description }.testTag(tag)
        .padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
        Text(text, style = rnText(12, 600), color = if (on) c.onTint else c.text, textAlign = TextAlign.Center)
    }
}

@Composable
internal fun PickerDialog(title: String, dismiss: () -> Unit, search: (@Composable () -> Unit)? = null, items: @Composable ColumnScope.() -> Unit) {
    val theme = LocalTheme.current
    val c = theme.colors
    BackHandler(onBack = dismiss)

    Box(Modifier.fillMaxSize().windowScrim(theme.pickerScrim).pointerInput(Unit) { detectTapGestures { dismiss() } }.windowImePadding().padding(20.dp),
        contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
            .pointerInput(Unit) { detectTapGestures { } }.padding(16.dp)) {
            Text(title, style = rnText(16, 700), color = c.text, modifier = Modifier.padding(bottom = 12.dp).semantics { heading() })
            search?.let { Box(Modifier.padding(bottom = 12.dp)) { it() } }
            Column(Modifier.heightIn(max = 260.dp).fillMaxWidth().clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape)
                .verticalScroll(rememberScrollState()).padding(vertical = 4.dp), content = items)
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.End) {
                Box(Modifier.heightIn(min = 44.dp).clickable(role = Role.Button, onClick = dismiss).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                    Text(t("common.cancel"), style = rnText(14, 700), color = c.secondaryText)
                }
            }
        }
    }
}

@Composable
internal fun PickerItem(text: String, tag: String? = null, description: String? = null, selected: Boolean? = null, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button, onClick = onClick)
        .then(if (description != null || selected != null) Modifier.semantics {
            description?.let { contentDescription = it }
            selected?.let { this.selected = it }
        } else Modifier)
        .then(if (tag != null) Modifier.testTag(tag) else Modifier).padding(horizontal = 14.dp, vertical = 10.dp), contentAlignment = Alignment.CenterStart) {
        Text(text, style = rnText(16, 400), color = c.text)
    }
}

internal fun destinationMatches(query: String, title: String): Boolean {
    val needle = query.trim().lowercase()
    return needle.isEmpty() || title.trim().lowercase().contains(needle)
}

@Composable
internal fun PickerHeading(text: String) {
    Text(text, style = rnText(16, 700), color = LocalTheme.current.colors.secondaryText, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
}

private fun InboxViewModel.editorRowLabel(id: String): String = when (id) {
    "status" -> t("taskEdit.statusLabel")
    "project", "area", "destination" -> t("task.destination")
    "section" -> t("taskEdit.sectionLabel")
    "startTime" -> t("taskEdit.startDateLabel")
    "dueDate" -> t("taskEdit.dueDateLabel")
    "reviewAt" -> t("taskEdit.reviewDateLabel")
    "recurrence" -> t("taskEdit.recurrenceLabel")
    "priority" -> t("taskEdit.priorityLabel")
    "energyLevel" -> t("taskEdit.energyLevel")
    "timeEstimate" -> t("taskEdit.timeEstimateLabel")
    else -> t("taskEdit.assignedTo")
}

private fun editorRowIcon(id: String): ImageVector = when (id) {
    "status" -> Lucide.ListTodo
    "project", "area", "destination" -> Lucide.Folder
    "section" -> Lucide.Layers
    "startTime" -> Lucide.Calendar
    "dueDate" -> Lucide.CalendarDays
    "reviewAt" -> Lucide.CalendarClock
    "recurrence" -> Lucide.Repeat
    "priority" -> Lucide.Flag
    "energyLevel" -> Lucide.BatteryCharging
    "timeEstimate" -> Lucide.Hourglass
    else -> Lucide.User
}

private fun InboxViewModel.editorRowValue(editor: TaskEditor, id: String): RowValue {
    val key = if (id == "project" || id == "area") "destination" else id
    editor.view.displayValues[key]?.let { return it }
    return RowValue(t("common.none"), "placeholder")
}

@Composable
private fun FieldOpenMenu(open: Pair<String, () -> Unit>?, field: String, content: @Composable (Pair<String, () -> Unit>?) -> Unit) {
    var shown by remember { mutableStateOf(false) }
    val c = LocalTheme.current.colors
    Box {
        content(open?.let { (label, _) -> label to { shown = true } })
        if (open != null) AnchoredMenu(expanded = shown, onDismissRequest = { shown = false }, containerColor = c.cardBg) {
            DropdownMenuItem(text = { Text(open.first, style = rnText(14, 400), color = c.text) },
                onClick = { shown = false; open.second() }, modifier = Modifier.testTag("task-field-open-$field"))
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun EditorChip(tag: String, spoken: String, enabled: Boolean, selected: Boolean, fill: Color, onClick: () -> Unit, modifier: Modifier = Modifier,
                       longPress: Pair<String, () -> Unit>? = null, content: @Composable RowScope.() -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(8.dp)
    Row(modifier
        .clearAndSetSemantics {
            contentDescription = spoken
            role = Role.DropdownList
            testTag = tag
            if (enabled) onClick { onClick(); true } else disabled()
            longPress?.let { (label, open) -> if (enabled) onLongClick(label) { open(); true } }
        }
        .fade(if (enabled) 1f else 0.6f).minimumInteractiveComponentSize().heightIn(min = 32.dp).clip(shape)
        .then(if (selected) Modifier.background(fill) else Modifier.border(1.dp, c.border, shape))
        .combinedClickable(enabled = enabled, role = Role.DropdownList, onLongClickLabel = longPress?.first, onLongClick = longPress?.second, onClick = onClick)
        .padding(start = 8.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        content()
        Icon(Lucide.ChevronDown, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EditorHeaderChips(model: InboxViewModel, editor: TaskEditor, locked: Boolean, statusMenuOpen: Boolean,
                              openProject: Pair<String, () -> Unit>?, openPicker: (String) -> Unit, onStatusMenu: (Boolean) -> Unit) = with(model) {
    val present = editor.view.sections.flatMap { it.fields }
    val showStatus = "status" in present
    val destination = present.firstOrNull { it == "project" || it == "area" }
    if (!showStatus && destination == null) return
    val theme = LocalTheme.current
    val c = theme.colors
    val wide = rowStacks(LocalDensity.current.fontScale)
    BoxWithConstraints(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        val projectMax = if (wide) maxWidth else maxWidth * 0.5f
        FlowRow(Modifier.testTag("task-header-chips"), horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            if (showStatus) Box {
                val status = editor.text("status")
                val value = editorRowValue(editor, "status")
                val colors = theme.status(status)
                EditorChip("editor-row-status", statusRowSemantics(editorRowLabel("status"), value), !locked, true, colors.bg, { onStatusMenu(true) }) {
                    Icon(statusIcon(status), null, tint = colors.text, modifier = Modifier.size(18.dp))
                    Text(value.text, style = rnText(14, 500), color = colors.text)
                }
                AnchoredMenu(expanded = statusMenuOpen, onDismissRequest = { onStatusMenu(false) }, containerColor = c.cardBg) {
                    FieldMenuItems(model, editor, "status") { onStatusMenu(false) }
                }
            }
            if (destination != null) {
                val value = editorRowValue(editor, destination)
                val empty = value.tone == "placeholder"
                FieldOpenMenu(openProject?.takeIf { !empty }, "project") { press ->
                    EditorChip("editor-row-destination", rowSemantics(editorRowLabel(destination), value, ""), !locked, !empty, c.filterBg,
                        { openPicker("destination") }, Modifier.widthIn(max = projectMax), longPress = press) {
                        if (empty) {
                            Icon(Lucide.Plus, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
                            Text(editorRowLabel(destination), style = rnText(14, 500), color = c.secondaryText)
                        } else {
                            Icon(editorRowIcon(destination), null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
                            Text(value.text, style = rnText(14, 500), color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EditorRow(model: InboxViewModel, editor: TaskEditor, id: String, locked: Boolean, openPicker: (String) -> Unit, menuOpen: Boolean,
                      onMenuOpen: (Boolean) -> Unit) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    val label = editorRowLabel(id)
    val value = editorRowValue(editor, id)
    val open = rowOpens(id)
    val rowTag = if (id == "project" || id == "area") "destination" else id
    val stacked = rowStacks(LocalDensity.current.fontScale)

    val priorityValue = editor.text("priority")
    val valueColor = when (value.tone) {
        "placeholder" -> c.secondaryText
        "danger" -> c.danger
        else -> c.text
    }
    val valueIcon: (@Composable () -> Unit)? = when {
        value.tone == "danger" -> { { Icon(Lucide.TriangleAlert, null, tint = c.danger, modifier = Modifier.size(14.dp)) } }
        value.tone == "value" && id == "priority" && priorityValue.isNotEmpty() -> { { Icon(Lucide.Flag, null, tint = theme.priority(priorityValue) ?: c.text, modifier = Modifier.size(13.dp)) } }
        else -> null
    }
    val trailingIcon = if (open == RowOpen.MENU) Lucide.ChevronDown else Lucide.ChevronRight
    val onRowClick = {
        when (open) {
            RowOpen.MENU -> onMenuOpen(true)
            RowOpen.PICKER -> openPicker(if (id == "section") "section" else "destination")
            RowOpen.SHEET -> openPicker("sheet:$id")
        }
    }
    val valueWeight = if (value.tone == "danger") 600 else 400
    val semanticsText = rowSemantics(label, value, t("agenda.overdue"))

    val rowSurface = @Composable { rowModifier: Modifier ->
        Box(rowModifier.heightIn(min = 48.dp)
            .clickable(enabled = !locked, role = Role.Button, onClick = onRowClick)
            .clearAndSetSemantics {
                contentDescription = semanticsText
                role = Role.Button
                testTag = "editor-row-$rowTag"
                if (!locked) onClick { onRowClick(); true } else disabled()
            }
            .padding(horizontal = 12.dp, vertical = 10.dp),
            contentAlignment = Alignment.CenterStart) {
            if (stacked) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(editorRowIcon(id), null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                        Text(label, style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.weight(1f))
                        Icon(trailingIcon, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        valueIcon?.invoke()
                        Text(value.text, style = rnText(14, valueWeight), color = valueColor)
                    }
                }
            } else {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(editorRowIcon(id), null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                    Text(label, style = rnText(14, 400), color = c.secondaryText, maxLines = 1, softWrap = false)
                    Row(Modifier.weight(1f), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                        valueIcon?.let {
                            it()
                            Spacer(Modifier.width(6.dp))
                        }
                        Text(value.text, style = rnText(14, valueWeight), color = valueColor,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End)
                    }
                    Icon(trailingIcon, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                }
            }
        }
    }

    when {
        open == RowOpen.MENU -> Column(Modifier.fillMaxWidth()) {
            Box(Modifier.fillMaxWidth()) {
                rowSurface(Modifier.fillMaxWidth())
                AnchoredMenu(expanded = menuOpen, onDismissRequest = { onMenuOpen(false) }, containerColor = c.cardBg) {
                    FieldMenuItems(model, editor, id) { onMenuOpen(false) }
                }
            }
            if (id == "timeEstimate") {
                val estimate = editor.view.fields.timeEstimate
                val customSelected = estimate.getBoolean("customSelected")
                if (customSelected || editor.view.fields.timeSpent) {
                    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                        if (customSelected) {
                            TypedInput(estimate.getString("customText"), "${t("taskEdit.timeEstimateLabel")}: ${estimate.getString("customLabel")}", !locked,
                                editor.pendingFor("timeEstimate"), number = false) { editDraft(JSONObject().put("type", "timeEstimate").put("text", it), "timeEstimate") }
                        }
                        if (editor.view.fields.timeSpent) {
                            FieldHeading(Lucide.History, t("taskEdit.timeSpentLabel"), Modifier.padding(top = 12.dp))
                            val spent = (editor.value("timeSpentMinutes") as? Number)?.toInt()?.toString() ?: ""
                            TypedInput(spent, t("taskEdit.timeSpentLabel"), !locked, editor.pendingFor("timeSpent")) {
                                editDraft(JSONObject().put("type", "timeSpent").put("text", it), "timeSpent")
                            }
                        }
                    }
                }
            }
        }
        id == "section" && editor.text("sectionId").isNotEmpty() -> Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            rowSurface(Modifier.weight(1f))
            SmallButton(Lucide.X, "${t("common.clear")} ${t("taskEdit.sectionLabel")}", !locked) {
                editFields(mapOf("sectionId" to ""))
            }
            Spacer(Modifier.width(8.dp))
        }
        else -> rowSurface(Modifier.fillMaxWidth())
    }
}


@Composable
private fun FieldMenuItems(model: InboxViewModel, editor: TaskEditor, id: String, dismiss: () -> Unit) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    val statusValue = editor.text("status")
    val priorityValue = editor.text("priority")
    when (id) {
        "status" -> {
            for (status in editor.view.statuses) {
                val active = statusValue == status
                val statusTint = theme.status(status).text
                DropdownMenuItem(
                    text = { Text(t("status.$status"), style = rnText(14, if (active) 600 else 400), color = c.text) },
                    leadingIcon = { Icon(statusIcon(status), null, tint = statusTint, modifier = Modifier.size(16.dp)) },
                    trailingIcon = if (active) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                    onClick = {
                        dismiss()
                        if (status == "waiting" && !active) openWaitingPrompt() else editFields(mapOf("status" to status))
                    },
                )
            }
            if ("done" in editor.view.statuses) {
                HorizontalDivider(color = c.border)
                DropdownMenuItem(
                    text = { Text(t("task.completedAtPromptTitle"), style = rnText(14, 400), color = c.text) },
                    leadingIcon = { Icon(Lucide.CalendarClock, null, tint = c.secondaryText, modifier = Modifier.size(16.dp)) },
                    onClick = {
                        dismiss()
                        completedAt.openEditor()
                    },
                )
            }
        }
        "priority" -> {
            DropdownMenuItem(
                text = { Text(t("common.none"), style = rnText(14, if (priorityValue.isEmpty()) 600 else 400), color = c.secondaryText) },
                trailingIcon = if (priorityValue.isEmpty()) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                onClick = { dismiss(); editFields(mapOf("priority" to "")) },
            )
            editor.view.priorities.forEach {
                val active = priorityValue == it
                val (choiceLabel, choiceHint) = editor.view.priorityChoices[it] ?: (t("priority.$it") to "")
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(choiceLabel, style = rnText(14, if (active) 600 else 400), color = c.text)
                            if (choiceHint.isNotEmpty()) Text(choiceHint, style = rnText(12, 400), color = c.secondaryText)
                        }
                    },
                    leadingIcon = { Icon(Lucide.Flag, null, tint = theme.priority(it) ?: c.text, modifier = Modifier.size(15.dp)) },
                    trailingIcon = if (active) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                    onClick = { dismiss(); editFields(mapOf("priority" to it)) },
                )
            }
        }
        "energyLevel" -> {
            val currentEnergy = editor.text("energyLevel")
            DropdownMenuItem(
                text = { Text(t("common.none"), style = rnText(14, if (currentEnergy.isEmpty()) 600 else 400), color = c.secondaryText) },
                trailingIcon = if (currentEnergy.isEmpty()) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                onClick = { dismiss(); editFields(mapOf("energyLevel" to "")) },
            )
            editor.view.energyLevels.forEach {
                val active = currentEnergy == it
                DropdownMenuItem(
                    text = { Text(t("energyLevel.$it"), style = rnText(14, if (active) 600 else 400), color = c.text) },
                    leadingIcon = { Icon(ENERGY_ICONS[it] ?: Lucide.BatteryMedium, null, tint = c.secondaryText, modifier = Modifier.size(16.dp)) },
                    trailingIcon = if (active) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                    onClick = { dismiss(); editFields(mapOf("energyLevel" to it)) },
                )
            }
        }
        "timeEstimate" -> {
            val currentEstimate = editor.text("timeEstimate")
            val estimate = editor.view.fields.timeEstimate
            val customSelected = estimate.getBoolean("customSelected")
            for ((optValue, optLabel) in editor.view.timeEstimates) {
                val active = !customSelected && currentEstimate == optValue
                DropdownMenuItem(
                    text = { Text(optLabel, style = rnText(14, if (active) 600 else 400), color = if (optValue.isEmpty()) c.secondaryText else c.text) },
                    trailingIcon = if (active) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                    onClick = { dismiss(); editFields(mapOf("timeEstimate" to optValue)) },
                )
            }
            val customLabel = estimate.getString("customLabel")
            DropdownMenuItem(
                text = { Text(customLabel, style = rnText(14, if (customSelected) 600 else 400), color = c.text) },
                trailingIcon = if (customSelected) { { Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp)) } } else null,
                onClick = { dismiss(); editFields(mapOf("timeEstimate" to estimate.getString("customValue"))) },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EditorFieldSheet(model: InboxViewModel, editor: TaskEditor, fieldId: String, locked: Boolean,
                             openPicker: (String) -> Unit, pickDate: (String) -> Unit, pickTime: (String) -> Unit,
                             expandDescription: () -> Unit, follow: (JSONObject) -> Unit, dismiss: () -> Unit) = with(model) {
    val c = LocalTheme.current.colors
    EditorSheet(dismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp)
            .testTag("editor-sheet-$fieldId")) {
            Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(editorRowLabel(fieldId), style = rnText(16, 700), color = c.text,
                    modifier = Modifier.weight(1f).semantics { heading() })
                Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = dismiss)
                    .testTag("editor-sheet-done").padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                    Text(t("common.done"), style = rnText(14, 700), color = c.tint)
                }
            }
            EditorField(model, editor, fieldId, locked, openPicker, pickDate, pickTime, expandDescription, follow)
        }
    }
}
