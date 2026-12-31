package tech.dongdongbh.mindwtr.pilot

import android.content.res.Configuration
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.ime
import androidx.compose.ui.unit.max
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import tech.dongdongbh.mindwtr.pilot.core.debugProperty
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.draw.shadow
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID


const val ADD_ANOTHER_KEY = "mindwtr:quickCapture:addAnother"


val CAPTURE_KINDS = setOf("capture", "captureLines", "capturePicker")


private val READ = JSONObject().put("read", true)


private const val CAPTURE_NOTE_LIMIT = 500_000

private fun JSONObject.typedNote(): String? = optJSONObject("edit")?.takeIf { it.optString("type") == "setNote" }?.getString("value")


data class CaptureDraft(
    val session: String,
    val text: String,
    val options: JSONObject,
    val view: JSONObject,
    val picker: JSONObject? = null,
    val expanded: Boolean = false,
    val captureId: String = UUID.randomUUID().toString(),
    val pickerRequestId: String = UUID.randomUUID().toString(),
    val pending: FailedAction? = null,
    val confirm: JSONObject? = null,
    val lineIds: List<String> = emptyList(),
    val requests: List<JSONObject> = emptyList(),
    val queuedSave: String? = null,
    val snapshot: String? = null,
    val snapshotTaken: Boolean = false,
    val linesText: String? = null,
) {

    fun reading(): CaptureDraft = if (requests.lastOrNull() === READ) this else copy(requests = requests + READ)

    fun readingIfChangedSince(asked: CaptureDraft): CaptureDraft =
        if (text != asked.text || picker?.toString() != asked.picker?.toString()) reading() else this

    fun note(): String = requests.lastOrNull { it.typedNote() != null }?.typedNote() ?: options.optString("note")

    val holdsText: Boolean get() = text.isNotBlank() || note().isNotBlank() || !linesText.isNullOrBlank()

    fun refused(): CaptureDraft {
        val kept = note().takeIf { it.length <= CAPTURE_NOTE_LIMIT } ?: options.optString("note")
        return copy(options = JSONObject(options.toString()).put("note", kept), requests = emptyList(), queuedSave = null)
    }

    fun state(): JSONObject = JSONObject().put("session", session).put("text", text).put("options", options).put("view", view)
        .put("picker", picker ?: JSONObject.NULL).put("expanded", expanded).put("captureId", captureId).put("pickerRequestId", pickerRequestId)
        .put("confirm", confirm ?: JSONObject.NULL).put("lineIds", lineIds.joinToString(","))
        .put("edits", org.json.JSONArray().apply { requests.forEach { request -> request.optJSONObject("edit")?.let(::put) } })
        .put("snapshot", snapshot ?: JSONObject.NULL).put("snapshotTaken", snapshotTaken)
        .put("linesText", linesText ?: JSONObject.NULL)
        .put("pending", pending?.let { JSONObject().put("kind", it.kind).put("id", it.id).put("title", it.title).put("patch", JSONObject(it.patch)) } ?: JSONObject.NULL)

    companion object {
        fun opened(view: JSONObject) = CaptureDraft(UUID.randomUUID().toString(), "", view.getJSONObject("options"), view)

        fun restore(saved: JSONObject): CaptureDraft = CaptureDraft(
            saved.getString("session"), saved.getString("text"), saved.getJSONObject("options"), saved.getJSONObject("view"),
            saved.optJSONObject("picker"), saved.getBoolean("expanded"), saved.getString("captureId"), saved.getString("pickerRequestId"),
            saved.optJSONObject("pending")?.let { action ->
                val patch = action.getJSONObject("patch")
                FailedAction(action.getString("kind"), action.getString("id"), action.getString("title"),
                    patch = patch.keys().asSequence().associateWith<String, String?> { patch.getString(it) })
            },
            saved.optJSONObject("confirm"), saved.getString("lineIds").split(",").mapNotNull { it.ifEmpty { null } },

            requests = saved.optJSONArray("edits")?.let { edits -> List(edits.length()) { JSONObject().put("edit", edits.getJSONObject(it)) } }.orEmpty(),
            snapshot = if (saved.isNull("snapshot")) null else saved.optString("snapshot"), snapshotTaken = saved.optBoolean("snapshotTaken"),
            linesText = if (saved.isNull("linesText")) null else saved.optString("linesText").ifEmpty { null },
        )
    }
}


internal fun <Engine, Reply> readThenPump(perform: (finished: () -> Unit, work: (Engine) -> Unit) -> Unit, ui: (() -> Unit) -> Unit, pump: () -> Unit,
                                          read: (Engine) -> Reply, keep: (Reply) -> Unit) =
    perform(pump) { engine -> val reply = read(engine); ui { keep(reply) } }


fun CaptureDraft.asOneTask(plan: JSONObject): CaptureDraft = copy(text = plan.getString("text"), confirm = null, lineIds = emptyList(),
    linesText = null, queuedSave = "save",
    requests = requests + JSONObject().put("edit", JSONObject().put("type", "setNote").put("value", plan.getString("note"))))


class CaptureStore(private val dir: File) {
    val file = File(dir, "capture")
    fun read(): CaptureDraft? = runCatching { CaptureDraft.restore(JSONObject(file.readText())) }.getOrNull()
    fun write(state: JSONObject) {
        dir.mkdirs()
        val partial = File(dir, "capture-partial")
        FileOutputStream(partial).use { out -> out.write(state.toString().toByteArray()); out.fd.sync() }
        check(partial.renameTo(file)) { "Cannot save the capture draft" }
    }
    fun delete() { file.delete() }
}

private fun JSONObject.text(name: String): String? = if (!has(name) || isNull(name)) null else getString(name)
private fun JSONObject.child(name: String): JSONObject? = if (!has(name) || isNull(name)) null else getJSONObject(name)
private fun JSONObject.items(name: String): List<JSONObject> = optJSONArray(name)?.let { list -> List(list.length()) { list.getJSONObject(it) } }.orEmpty()


@Composable
internal fun RnSwitch(on: Boolean, enabled: Boolean, label: String, props: RnSwitchProps, toggle: () -> Unit) {
    Box(Modifier.toggleable(on, enabled = enabled, role = Role.Switch) { toggle() }.semantics { contentDescription = label }) {
        RnSwitchGraphic(on, enabled, props)
    }
}


@Composable
internal fun RnSwitchGraphic(on: Boolean, enabled: Boolean, props: RnSwitchProps) {
    val theme = LocalTheme.current
    Box(Modifier.size(46.67.dp, 27.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(24.dp, 14.dp).clip(CircleShape).background(if (on) props.trackOn else props.trackOff))
        val thumb = theme.switchThumbShade((if (on) props.thumbOn else props.thumbOff) ?: theme.switchThumb(on, enabled, isSystemInDarkTheme()))
        Box(Modifier.offset(x = if (on) 10.dp else (-10).dp).size(20.dp).shadow(2.dp, CircleShape).clip(CircleShape).background(thumb))
    }
}


private const val PREVIEW_CHIPS = 6
private val CARD_ROOM = 300.dp


@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CapturePopup(model: InboxViewModel, draft: CaptureDraft) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    val view = draft.view
    val copy = view.getJSONObject("text")
    val failed = failedAction != null

    val voiceBusy = voice.state.busy
    val locked = busy || failed || voiceBusy
    val canSave = view.getBoolean("canSave") && writable && !busy && !voiceBusy && (failedAction == null || failedAction == draft.pending && draft.pending?.kind == "capture")
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val titleFocus = remember { FocusRequester() }
    var pickDay by rememberSaveable { mutableStateOf(false) }
    var pickTime by rememberSaveable { mutableStateOf(false) }
    var helpOpen by rememberSaveable(draft.session) { mutableStateOf(false) }

    var expandPending by remember { mutableStateOf(false) }
    val imeVisible = WindowInsets.isImeVisible
    LaunchedEffect(expandPending, imeVisible) {
        if (!expandPending) return@LaunchedEffect
        if (imeVisible) delay(500)
        expandPending = false
        setCaptureExpanded(true)
    }

    DisposableEffect(Unit) { onDispose { keyboard?.hide() } }


    LaunchedEffect(draft.session, locked) { if (!draft.expanded && !locked) { delay(120); runCatching { titleFocus.requestFocus() } } }


    val clipboard = LocalClipboardManager.current
    LaunchedEffect(draft.session) {
        withContext(Dispatchers.IO) { debugProperty("clipboard") }.takeIf { it.isNotEmpty() }?.let { clipboard.setText(AnnotatedString(it.replace("\\n", "\n"))) }
    }

    LaunchedEffect(busy, failed) { if (!busy && !failed) pumpCapture() }
    val closable = !busy && !failed && !voiceBusy

    val importText = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let(::importCaptureText) }
    BackHandler(enabled = !failed) {
        if (busy || voiceBusy) return@BackHandler
        when {
            draft.confirm != null -> cancelCaptureLines()
            draft.picker != null -> closeCapturePicker()
            else -> closeCapture()
        }
    }
    val toggleMore = {
        if (draft.expanded) setCaptureExpanded(false) else {
            focusManager.clearFocus()
            keyboard?.hide()
            expandPending = true
        }
    }

    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    val optionsScroll = landscape || LocalDensity.current.fontScale >= 1.3f
    val keyboardTop = WindowInsets.ime.asPaddingValues().calculateBottomPadding()
    val statusTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val navigation = windowNavigationBottom()
    BoxWithConstraints(Modifier.fillMaxSize().windowScrim(theme.scrim).testTag("quick-capture")) {
        val sheetMax = max(260.dp, maxHeight - max(statusTop, 12.dp) - 8.dp)
        var titleInLine by remember(landscape, imeVisible) { mutableStateOf(false) }
        if (landscape && imeVisible && maxHeight - keyboardTop - statusTop < CARD_ROOM) titleInLine = true
        val clearOfStatusBar = when {
            sheetAlignment() != Alignment.BottomCenter -> 0.dp
            !landscape -> max(statusTop, 12.dp) + 8.dp
            titleInLine -> statusTop
            else -> 0.dp
        }
        val footerScrolls = landscape || optionsScroll && maxHeight - keyboardTop < 440.dp
        Box(Modifier.fillMaxSize().pointerInput(closable) { detectTapGestures { if (closable) closeCapture() } })
        Column(Modifier.align(sheetAlignment()).windowImePadding().padding(top = clearOfStatusBar).widthIn(max = 860.dp).fillMaxWidth().heightIn(max = sheetMax)
            .clip(sheetShape(20.dp)).background(c.cardBg).pointerInput(Unit) { detectTapGestures { } }
            .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = if (titleInLine) 8.dp else if (draft.expanded) max(20.dp, navigation + 12.dp) else max(12.dp, navigation + 6.dp))) {
            val close = copy.getString("close")
            if (!titleInLine) Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(copy.getString("title"), style = rnText(16, 700), color = c.text, maxLines = 2, modifier = Modifier.weight(1f).semantics { heading() })
                Box(Modifier.height(36.dp).requiredSize(48.dp).clip(CircleShape).clickable(enabled = closable, role = Role.Button) { closeCapture() }
                    .semantics { contentDescription = close }, contentAlignment = Alignment.Center) {
                    Icon(Lucide.X, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
                }
            }
            val footer = @Composable {

                Column(Modifier.padding(top = if (draft.expanded) 10.dp else 8.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val addAnother = view.getJSONObject("addAnother")
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val on = addAnother.getBoolean("value")
                        val label = addAnother.getString("label")
                        RnSwitch(on, enabled = !locked, label = label, props = theme.captureSwitch) { setCaptureAddAnother(addAnother) }
                        Text(label, style = rnText(12, 600), color = c.text, maxLines = 2, modifier = Modifier.padding(start = 8.dp))
                    }
                    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        val pill = RoundedCornerShape(999.dp)
                        val saveAndEdit = copy.getString("saveAndEdit")

                        Box(Modifier.fade(if (canSave) 1f else 0.5f).widthIn(min = 112.dp).heightIn(min = 48.dp).clip(pill).rnBorder(1.dp, c.border, pill)
                            .clickable(enabled = canSave, role = Role.Button) { focusManager.clearFocus(); saveCapture(openAfterSave = true) }
                            .padding(horizontal = 16.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
                            Text(saveAndEdit, style = rnText(13, 700), color = c.text, textAlign = TextAlign.Center)
                        }
                        Box(Modifier.fade(if (canSave) 1f else 0.5f).widthIn(min = 104.dp).heightIn(min = 48.dp).clip(pill).background(theme.filledBg)
                            .clickable(enabled = canSave, role = Role.Button) { saveCapture(openAfterSave = false) }
                            .padding(horizontal = 16.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
                            Text(copy.getString("save"), style = rnText(13, 700), color = theme.filledText)
                        }
                    }
                }
            }


            Column(if (optionsScroll) Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).testTag("capture-scroll").padding(top = 2.dp)
                else Modifier.weight(1f, fill = false)) {

                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TitleField(draft.text, copy.getString("inputLabel"), !locked, Modifier.weight(1f).overhangVertically(2.dp).focusRequester(titleFocus)) { typed -> typeCapture(typed) }
                    MicButton(voice.state) { voice.toggle(draft.text, draft.options) }
                    if (titleInLine) Box(Modifier.size(48.dp).clip(CircleShape).clickable(enabled = closable, role = Role.Button) { closeCapture() }
                        .semantics { contentDescription = close }, contentAlignment = Alignment.Center) {
                        Icon(Lucide.X, null, tint = c.secondaryText, modifier = Modifier.size(18.dp))
                    }
                }

                NoteField(draft, copy.getString("notePlaceholder"), copy.getString("noteLabel"), !locked) { note ->
                    editCapture(JSONObject().put("type", "setNote").put("value", note))
                }
                val preview = view.items("preview")
                if (preview.isNotEmpty()) PreviewStrip(preview, Modifier.padding(top = 8.dp), !locked) { edit ->
                    editCapture(edit)
                    titleFocus.requestFocus()
                }
                RecordingRows(voice.state)
                view.optJSONObject("destination")?.let { destination -> Row(Modifier.padding(top = 8.dp)) {
                    OptionChip(destinationIcon(destination), destinationText(destination, t("task.destination")),
                        t("task.destination") + ": " + destination.getString("accessibilityLabel"), !locked, fill = false,
                        iconTint = if (destination.getBoolean("available")) null else c.warning,
                        modifier = Modifier.testTag("capture-destination"),
                        onLongClick = { openCapturePicker("destination") }) { openCapturePicker("destination") }
                } }
                FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
                    itemVerticalAlignment = Alignment.CenterVertically) {
                    if (!draft.expanded) {
                        val contexts = view.getJSONObject("contexts")
                        OptionChip(Lucide.AtSign, contexts.getString("label"), contexts.getString("accessibilityLabel"), !locked, collapsed = true,
                            onLongClick = { editCapture(contexts.getJSONObject("reset")) }) { openCapturePicker("context") }
                        FocusChip(model, view, collapsed = true, locked = locked)
                    }
                    val moreLabel = copy.getString(if (draft.expanded) "hideOptions" else "more")
                    val pill = RoundedCornerShape(999.dp)
                    Row(Modifier.heightIn(min = 40.dp).widthIn(min = 96.dp).clip(pill).background(c.filterBg).rnBorder(1.dp, c.border, pill)
                        .clickable(role = Role.Button) { toggleMore() }.semantics { contentDescription = moreLabel }.padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Lucide.SlidersHorizontal, null, tint = c.text, modifier = Modifier.size(16.dp))
                        Text(moreLabel, style = rnText(12, 700), color = c.text, maxLines = 1)
                        Icon(if (draft.expanded) Lucide.ChevronUp else Lucide.ChevronDown, null, tint = c.secondaryText, modifier = Modifier.size(16.dp))
                    }
                }
                if (draft.expanded) Column(if (optionsScroll) Modifier else Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    FlowRow(Modifier.padding(top = 10.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FocusChip(model, view, collapsed = false, locked = locked)
                        view.getJSONObject("due").child("time")?.let { time ->
                            OptionChip(Lucide.Clock, time.getString("label"), time.getString("accessibilityLabel"), !locked,
                                onLongClick = { editCapture(time.getJSONObject("clear")) }) { focusManager.clearFocus(); pickTime = true }
                        }
                        val contexts = view.getJSONObject("contexts")
                        OptionChip(Lucide.AtSign, contexts.getString("label"), contexts.getString("accessibilityLabel"), !locked,
                            onLongClick = { editCapture(contexts.getJSONObject("reset")) }) { openCapturePicker("context") }
                        val area = view.getJSONObject("area")
                        OptionChip(Lucide.Layers, area.getString("label"), area.getString("accessibilityLabel"), !locked,
                            onLongClick = { editCapture(area.getJSONObject("reset")) }) { openCapturePicker("area") }
                        val project = view.getJSONObject("project")
                        OptionChip(Lucide.Folder, project.getString("label"), project.getString("accessibilityLabel"), !locked,
                            onLongClick = { editCapture(project.getJSONObject("reset")) }) { openCapturePicker("project") }
                        view.child("priority")?.let { priority ->
                            OptionChip(Lucide.Flag, priority.getString("label"), priority.getString("accessibilityLabel"), !locked,
                                iconTint = theme.priority(priority.text("value")),
                                onLongClick = { editCapture(priority.getJSONObject("reset")) }) { openCapturePicker("priority") }
                        }
                    }
                    val help = copy.getString("syntaxHelp")
                    Row(Modifier.padding(top = 8.dp).clickable(role = Role.Button) { helpOpen = !helpOpen }.semantics { contentDescription = help }
                        .padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (helpOpen) Lucide.ChevronUp else Lucide.ChevronDown, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
                        Text(help, style = rnText(11, 600), color = c.secondaryText, modifier = Modifier.padding(start = 4.dp))
                    }
                    if (helpOpen) Text(copy.getString("syntaxHelpText"), style = rnText(11, 500, 15), color = c.secondaryText, modifier = Modifier.padding(top = 4.dp))
                    ImportTextButton(!locked) { importText.launch(arrayOf("text/plain")) }
                    DueDates(view.getJSONObject("due"), !locked, { editCapture(it) }) { focusManager.clearFocus(); pickDay = true }
                }

                if (footerScrolls) footer()
            }
            if (!footerScrolls) footer()
        }

        ToastCard(model, Modifier.align(Alignment.BottomCenter).windowImePadding().padding(bottom = 16.dp + (navigation - keyboardTop).coerceAtLeast(0.dp)))
        draft.picker?.let { picker -> view.child("picker")?.takeIf { it.getString("kind") == picker.getString("kind") }?.let { CapturePicker(model, draft, it, locked) } }
        draft.confirm?.let { LinesConfirm(model, it, locked) }
    }

    voiceAlert?.let { (title, message) ->
        ThemedAlert(title, message, okTag = "voice-alert-ok", onDismiss = ::dismissVoiceAlert)
    }

    val due = view.getJSONObject("due")
    if (pickDay) DayPickerDialog(due.getJSONObject("custom").getString("startDay"), { pickDay = false }) { day ->
        editCapture(JSONObject().put("type", "setDueDay").put("day", day))
    }
    if (pickTime) {
        val (hour, minute) = due.child("time")?.getString("start")?.split(":")?.mapNotNull { it.toIntOrNull() }?.takeIf { it.size == 2 }?.let { it[0] to it[1] } ?: (0 to 0)
        ClockPickerDialog(hour, minute, { pickTime = false }) { time -> editCapture(JSONObject().put("type", "setDueTime").put("time", time)) }
    }
}


@Composable
private fun MicButton(state: VoiceUi, toggle: () -> Unit) {
    val c = LocalTheme.current.colors
    val shape = RoundedCornerShape(12.dp)
    val label = t(if (state.recording) "quickAdd.audioStop" else "quickAdd.audioRecord")
    Box(Modifier.fade(if (state.busy) 0.6f else 1f).size(40.dp).clip(shape).background(if (state.recording) c.danger else c.filterBg)
        .rnBorder(1.dp, c.border, shape).clickable(enabled = !state.busy, role = Role.Button) { toggle() }
        .semantics { contentDescription = label }.testTag("capture-mic"), contentAlignment = Alignment.Center) {
        Icon(if (state.recording) Lucide.Square else Lucide.Mic, null, tint = if (state.recording) c.onTint else c.text, modifier = Modifier.size(16.dp))
    }
}


@Composable
private fun RecordingRows(state: VoiceUi) {
    val c = LocalTheme.current.colors
    if (state.recording) Row(Modifier.padding(top = 8.dp).testTag("capture-recording"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(c.danger))
        Text(t("quickAdd.audioRecording"), style = rnText(12, 600), color = c.danger, maxLines = 1)
    }
    if (state.busy) Row(Modifier.padding(top = 8.dp).testTag("capture-processing").semantics { liveRegion = LiveRegionMode.Polite }) {
        Text(t("quickAdd.audioProcessing"), style = rnText(12, 600), color = c.secondaryText, maxLines = 2)
    }
}


private fun Modifier.overhangVertically(overhang: Dp) = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    val height = (placeable.height - 2 * overhang.roundToPx()).coerceAtLeast(0)
    layout(placeable.width, height) { placeable.place(0, (height - placeable.height) / 2) }
}


@Composable
private fun InboxViewModel.TitleField(value: String, label: String, enabled: Boolean, modifier: Modifier, onChange: (String) -> Unit) {
    val c = LocalTheme.current.colors
    var field by remember(capture?.session) { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    var suggestions by remember(capture?.session) { mutableStateOf<JSONObject?>(null) }
    var focused by remember { mutableStateOf(false) }
    if (field.text != value) field = TextFieldValue(value, TextRange(value.length))
    LaunchedEffect(field.text, field.selection, field.composition, enabled, focused) {
        suggestions = null
        if (!enabled || !focused || field.composition != null || !field.selection.collapsed) return@LaunchedEffect
        suggestions = captureAutocomplete(field.text, field.selection.start, field.selection.end)
    }
    val shape = RoundedCornerShape(12.dp)
    Column(modifier) {
        BasicTextField(field, { typed -> field = typed; if (typed.text != value) onChange(typed.text) }, enabled = enabled,
            textStyle = rnText(15, 400).copy(color = if (enabled) c.text else c.secondaryText), cursorBrush = SolidColor(c.tint),

            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { saveCapture(openAfterSave = false) }),


            modifier = Modifier.onFocusChanged { focused = it.isFocused }.onPreviewKeyEvent { event ->
                if (field.composition != null) return@onPreviewKeyEvent false
                val enter = event.key == Key.Enter || event.key == Key.NumPadEnter
                if (enter && event.type == KeyEventType.KeyDown) saveCapture(openAfterSave = false)
                enter
            }.fillMaxWidth().height(LocalDensity.current.grownWithText(24.dp, 15.sp) + 20.dp).clip(shape).background(c.inputBg).rnBorder(1.dp, c.border, shape)
                .testTag("capture-title").semantics { contentDescription = label },
            decorationBox = { inner ->
                Box(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(label, style = rnText(15, 400), color = c.secondaryText)
                    inner()
                }
            })
        val current = suggestions?.takeIf { it.optString("originalText") == field.text && it.optInt("caret") == field.selection.start
            && field.selection.collapsed && field.composition == null && enabled && focused }
        for (item in current?.items("items").orEmpty()) {
            PickerRow(item.getString("label"), item.getString("label"), enabled = enabled) {
                if (current?.optString("originalText") == field.text && current.optInt("caret") == field.selection.start
                    && field.selection.collapsed && field.composition == null) {
                    field = TextFieldValue(item.getString("text"), TextRange(item.getInt("caret")))
                    suggestions = null
                    onChange(field.text)
                    item.optJSONObject("edit")?.let(::editCapture)
                }
            }
        }
    }
}


@Composable
private fun NoteField(draft: CaptureDraft, placeholder: String, label: String, enabled: Boolean, send: (String) -> Unit) {
    val c = LocalTheme.current.colors
    val value = draft.note()
    var field by remember(draft.session) { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    if (field.text != value) field = TextFieldValue(value, TextRange(value.length))
    val shape = RoundedCornerShape(12.dp)
    BasicTextField(field, { typed -> val changed = typed.text != field.text; field = typed; if (changed) send(typed.text) }, enabled = enabled,
        textStyle = rnText(15, 400).copy(color = if (enabled) c.text else c.secondaryText), cursorBrush = SolidColor(c.tint),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        modifier = Modifier.padding(top = 8.dp).fillMaxWidth().heightIn(min = 44.dp, max = 96.dp).clip(shape).background(c.inputBg)
            .rnBorder(1.dp, c.border, shape).semantics { contentDescription = label }.testTag("capture-note"),
        decorationBox = { inner ->
            Box(Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                if (field.text.isEmpty()) Text(placeholder, style = rnText(15, 400), color = c.secondaryText)
                inner()
            }
        })
}


@Composable
private fun ImportTextButton(enabled: Boolean, pick: () -> Unit) {
    val c = LocalTheme.current.colors
    val pill = RoundedCornerShape(999.dp)
    val label = t("quickAdd.bulkImportTextFileLabel")
    Row(Modifier.padding(top = 8.dp).heightIn(min = 38.dp).clip(pill).background(c.filterBg).rnBorder(1.dp, c.border, pill)
        .clearAndSetSemantics { contentDescription = label; role = Role.Button; testTag = "capture-import-text"; if (enabled) onClick { pick(); true } else disabled() }
        .clickable(enabled = enabled, onClick = pick).padding(horizontal = 10.dp, vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Lucide.FileText, null, tint = c.text, modifier = Modifier.size(16.dp))
        Text(t("quickAdd.bulkImportTextFile"), style = rnText(12, 700), color = c.text, maxLines = 2)
    }
}


internal class KeepDateText(val label: String, val edit: JSONObject)


internal fun keepDateText(entry: JSONObject): KeepDateText? = entry.optJSONObject("keepAsText")?.let { keep ->
    KeepDateText(keep.getString("label"), JSONObject().put("type", "keepDateText").put("value", keep.getString("text")))
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PreviewStrip(entries: List<JSONObject>, modifier: Modifier, enabled: Boolean, send: (JSONObject) -> Unit) {
    val theme = LocalTheme.current
    val c = theme.colors
    val pill = RoundedCornerShape(999.dp)
    FlowRow(modifier.fillMaxWidth().testTag("quick-add-preview"), horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        for (entry in entries.take(PREVIEW_CHIPS)) Box(contentAlignment = Alignment.CenterEnd) {
            val warning = entry.getString("tone") == "warning"
            val keep = keepDateText(entry)

            Row(Modifier.clip(pill).background(if (warning) theme.dangerWash else c.filterBg).rnBorder(1.dp, if (warning) c.danger else c.border, pill)
                .padding(horizontal = 9.dp, vertical = 3.dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                entry.text("label")?.let { Text(it, style = rnText(11, 400, 13), color = if (warning) c.danger else c.secondaryText, maxLines = 1) }
                Text(entry.getString("value"), style = rnText(11, 600, 13), color = if (warning) c.danger else c.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false))
                if (keep != null) Icon(Lucide.X, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
            }
            if (keep != null) Box(Modifier.overhangVertically(8.dp).size(48.dp).clip(CircleShape).clickable(enabled = enabled, role = Role.Button) { send(keep.edit) }
                .semantics { contentDescription = keep.label }.testTag("quick-add-keep-date-text"))
        }
        if (entries.size > PREVIEW_CHIPS) Box(Modifier.clip(pill).background(c.filterBg).rnBorder(1.dp, c.border, pill).padding(horizontal = 9.dp, vertical = 3.dp)) {
            Text("+${entries.size - PREVIEW_CHIPS}", style = rnText(11, 600, 13), color = c.secondaryText)
        }
    }
}


@OptIn(ExperimentalFoundationApi::class)
private fun noDestinationYet(destination: JSONObject): Boolean =
    destination.getJSONObject("value").getString("kind") == "none" && destination.isNull("pendingProjectTitle")

internal fun destinationText(destination: JSONObject, name: String): String =
    if (noDestinationYet(destination)) name else "$name: ${destination.getString("label")}"

internal fun destinationIcon(destination: JSONObject): ImageVector = if (noDestinationYet(destination)) Lucide.Plus else Lucide.Folder

@Composable
private fun RowScope.OptionChip(icon: ImageVector, label: String, description: String, enabled: Boolean, collapsed: Boolean = false,
                                fill: Boolean = !collapsed, iconTint: Color? = null, modifier: Modifier = Modifier,
                                onLongClick: () -> Unit, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    val pill = RoundedCornerShape(999.dp)
    Row(modifier.then(if (fill) Modifier.weight(1f).widthIn(min = 120.dp) else Modifier)
        .heightIn(min = if (collapsed) 40.dp else 44.dp).clip(pill).background(c.filterBg).rnBorder(1.dp, c.border, pill)
        .combinedClickable(enabled = enabled, role = Role.Button, onLongClick = onLongClick, onClick = onClick)
        .semantics { contentDescription = description }.padding(horizontal = if (collapsed) 12.dp else 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = iconTint ?: c.text, modifier = Modifier.size(16.dp))
        Text(label, style = rnText(12, if (collapsed) 700 else 600), color = c.text, textAlign = TextAlign.Center,
            maxLines = if (collapsed) 1 else 2, overflow = TextOverflow.Ellipsis)
    }
}


internal fun focusChipDescription(focus: JSONObject): String =
    focus.getString("accessibilityLabel").let { if (focus.getBoolean("enabled")) it else "${focus.getString("label")}. $it" }


@Composable
private fun RowScope.FocusChip(model: InboxViewModel, view: JSONObject, collapsed: Boolean, locked: Boolean) = with(model) {
    val theme = LocalTheme.current
    val c = theme.colors
    val focus = view.getJSONObject("focus")
    val on = focus.getBoolean("selected")
    val label = focusChipDescription(focus)
    val pill = RoundedCornerShape(999.dp)
    Row(Modifier.fade(if (focus.getBoolean("enabled")) 1f else 0.5f).then(if (collapsed) Modifier else Modifier.weight(1f).widthIn(min = 120.dp)).heightIn(min = if (collapsed) 40.dp else 44.dp)
        .clip(pill).background(if (on) theme.starWash else c.filterBg).rnBorder(1.dp, if (on) theme.star else c.border, pill)
        .clickable(enabled = !locked, role = Role.Button) { editCapture(focus.getJSONObject("edit")) }
        .semantics { contentDescription = label; selected = on }.padding(horizontal = if (collapsed) 12.dp else 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
        Icon(if (on) Lucide.StarFilled else Lucide.Star, null, tint = if (on) theme.star else c.text, modifier = Modifier.size(16.dp))
        Text(focus.getString("label"), style = rnText(12, 600), color = if (on) theme.star else c.text, maxLines = 1)
    }
}


@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun DueDates(due: JSONObject, enabled: Boolean, send: (JSONObject) -> Unit, pick: () -> Unit) {
    val c = LocalTheme.current.colors
    val pill = RoundedCornerShape(999.dp)
    FlowRow(Modifier.padding(top = 8.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (chip in due.items("quickDates")) {
            val on = chip.getBoolean("selected")
            val label = chip.getString("label")
            Box(Modifier.weight(1f).widthIn(min = 92.dp).heightIn(min = 34.dp).clip(pill).background(if (on) c.tint else c.filterBg)
                .rnBorder(1.dp, if (on) c.tint else c.border, pill).clickable(enabled = enabled, role = Role.Button) { send(chip.getJSONObject("edit")) }
                .semantics { contentDescription = label; selected = on }.padding(horizontal = 10.dp, vertical = 7.dp), contentAlignment = Alignment.Center) {
                Text(label, style = rnText(12, 600), color = if (on) c.onTint else c.secondaryText, textAlign = TextAlign.Center, maxLines = 2)
            }
        }
        val custom = due.getJSONObject("custom")
        Row(Modifier.weight(1f).widthIn(min = 120.dp).heightIn(min = 34.dp).clip(pill).rnBorder(1.dp, c.border, pill)
            .combinedClickable(enabled = enabled, role = Role.Button, onLongClick = { send(due.getJSONObject("clear")) }, onClick = pick)
            .semantics { contentDescription = custom.getString("accessibilityLabel") }.padding(horizontal = 10.dp, vertical = 7.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
            Icon(Lucide.CalendarDays, null, tint = c.secondaryText, modifier = Modifier.size(14.dp))
            Text(custom.getString("label"), style = rnText(12, 600), color = c.secondaryText, maxLines = 2, textAlign = TextAlign.Center)
        }
    }
}


@Composable
internal fun PickerCard(title: String, dismiss: () -> Unit, content: @Composable () -> Unit) {
    val theme = LocalTheme.current
    val c = theme.colors
    Box(Modifier.fillMaxSize().windowScrim(theme.scrim).pointerInput(Unit) { detectTapGestures { dismiss() } }.windowImePadding().padding(horizontal = 20.dp),
        contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(16.dp)
        Column(Modifier.fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape).pointerInput(Unit) { detectTapGestures { } }
            .padding(16.dp)) {
            Text(title, style = rnText(14, 700), color = c.text, modifier = Modifier.padding(bottom = 8.dp).semantics { heading() })
            content()
        }
    }
}

@Composable
private fun PickerRow(label: String, description: String, selected: Boolean = false, color: Color? = null, leading: ImageVector? = null,
                      leadingTint: Color? = null, enabled: Boolean, onClick: () -> Unit) {
    val c = LocalTheme.current.colors
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).then(if (selected) Modifier.background(c.filterBg) else Modifier)
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = description; this.selected = selected }
        .padding(horizontal = 12.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        leading?.let { Icon(it, null, tint = leadingTint ?: color ?: c.text, modifier = Modifier.size(16.dp)) }
        Text(label, style = rnText(14, 600), color = color ?: c.text, modifier = Modifier.weight(1f, fill = false))
        if (selected) Icon(Lucide.Check, null, tint = c.tint, modifier = Modifier.size(16.dp))
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InboxViewModel.CapturePicker(model: InboxViewModel, draft: CaptureDraft, picker: JSONObject, locked: Boolean) {
    val theme = LocalTheme.current
    val c = theme.colors
    val kind = picker.getString("kind")
    val listShape = RoundedCornerShape(10.dp)
    val list = @Composable { rows: @Composable () -> Unit ->
        Column(Modifier.padding(top = 10.dp).fillMaxWidth().heightIn(max = 220.dp).clip(listShape).rnBorder(1.dp, c.border, listShape)
            .verticalScroll(rememberScrollState()).padding(vertical = 6.dp)) { rows() }
    }
    if (kind == "destination") return CaptureDestinationPicker(draft, picker, locked)
    PickerCard(picker.getString("title"), this::closeCapturePicker) {
        if (kind != "priority") {
            val query = draft.picker?.optString("query").orEmpty()
            val submit = {
                when (kind) {
                    "context" -> picker.child("add")?.let { add -> pickCapture(add.getJSONObject("edit"), close = false, clearQuery = true) }
                    else -> if (query.isNotBlank()) submitCapturePicker()
                }
            }
            var field by remember(kind) { mutableStateOf(TextFieldValue(query, TextRange(query.length))) }
            if (field.text != query) field = TextFieldValue(query, TextRange(query.length))
            BasicTextField(field, { typed -> field = typed; if (typed.text != query) captureQuery(typed.text) }, enabled = !locked, singleLine = true,
                textStyle = rnText(14, 400).copy(color = c.text), cursorBrush = SolidColor(c.tint),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { submit() }),
                modifier = Modifier.fillMaxWidth().clip(listShape).background(c.inputBg).rnBorder(1.dp, c.border, listShape)
                    .semantics { contentDescription = picker.getString("title") },
                decorationBox = { inner ->
                    Box(Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                        if (field.text.isEmpty()) Text(picker.getString("placeholder"), style = rnText(14, 400), color = c.secondaryText)
                        inner()
                    }
                })
            (picker.child("create") ?: picker.child("add"))?.let { row ->
                PickerRow(row.getString("label"), row.getString("accessibilityLabel"), color = c.tint, leading = Lucide.PlusMedium, enabled = !locked) { submit() }
            }
        }
        when (kind) {
            "context" -> {
                val chosen = picker.items("selected")
                if (chosen.isNotEmpty()) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (chip in chosen) {
                        val pill = RoundedCornerShape(999.dp)
                        Text(chip.getString("label"), style = rnText(12, 600), color = c.text, modifier = Modifier.clip(pill).background(c.filterBg)
                            .rnBorder(1.dp, c.border, pill).clickable(enabled = !locked, role = Role.Button) { pickCapture(chip.getJSONObject("edit"), close = false) }
                            .semantics { contentDescription = chip.getString("accessibilityLabel") }.padding(horizontal = 10.dp, vertical = 6.dp))
                    }
                }
                list {
                    val clear = picker.getJSONObject("clear")
                    PickerRow(clear.getString("label"), clear.getString("label"), enabled = !locked) { pickCapture(clear.getJSONObject("edit"), close = true, clearQuery = true) }
                    for (row in picker.items("items")) {
                        PickerRow(row.getString("label"), row.getString("accessibilityLabel"), selected = row.getBoolean("selected"), enabled = !locked) {
                            pickCapture(row.getJSONObject("edit"), close = false, clearQuery = true)
                        }
                    }
                }
            }
            "priority" -> {
                val none = picker.getJSONObject("none")
                PickerRow(none.getString("label"), none.getString("label"), leading = Lucide.Flag, enabled = !locked) { pickCapture(none.getJSONObject("edit"), close = true) }
                for (row in picker.items("items")) {
                    PickerRow(row.getString("label"), row.getString("label"), selected = row.getBoolean("selected"), leading = Lucide.Flag,
                        leadingTint = theme.priority(row.getString("value")), enabled = !locked) { pickCapture(row.getJSONObject("edit"), close = true) }
                }
            }
            else -> list {
                val none = picker.getJSONObject("none")
                PickerRow(none.getString("label"), none.getString("label"), selected = none.optBoolean("selected"), enabled = !locked) { pickCapture(none.getJSONObject("edit"), close = true, clearQuery = true) }
                for (row in picker.items("items")) {
                    PickerRow(row.getString("label"), row.getString("label"), selected = row.optBoolean("selected"), enabled = !locked) {
                        pickCapture(row.getJSONObject("edit"), close = true, clearQuery = true)
                    }
                }
            }
        }
    }
}


@Composable
private fun InboxViewModel.CaptureDestinationPicker(draft: CaptureDraft, picker: JSONObject, locked: Boolean) {
    val pick = { edit: JSONObject -> if (!locked) pickCapture(edit, close = true, clearQuery = true) }
    PickerDialog(picker.getString("title"), this::closeCapturePicker, search = {
        ModalInput(draft.picker?.optString("query").orEmpty(), picker.getString("placeholder"), picker.getString("title"),
            Modifier.testTag("capture-destination-search"), enabled = !locked) { captureQuery(it) }
    }) {
        val none = picker.getJSONObject("none")
        PickerItem(none.getString("label"), selected = none.getBoolean("selected")) { pick(none.getJSONObject("edit")) }
        val items = picker.items("items")
        val areaLabel = t("taskEdit.areaLabel")
        val projectsLabel = t("nav.projects")
        for ((group, heading) in listOf("area" to areaLabel, "project" to projectsLabel, "deferred" to t("projects.deferredSection"))) {
            val rows = items.filter { it.getString("group") == group }
            if (group != "deferred" || rows.isNotEmpty()) PickerHeading(heading)
            for (row in rows) {
                val label = row.getString("label")
                PickerItem(label, "capture-destination-$group", "${if (group == "area") areaLabel else projectsLabel}: $label", row.getBoolean("selected")) {
                    pick(row.getJSONObject("edit"))
                }
            }
        }
        if (items.isEmpty()) Text(t("common.noMatches"), style = rnText(16, 400), color = LocalTheme.current.colors.secondaryText,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp).semantics { liveRegion = LiveRegionMode.Polite })
    }
}


@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InboxViewModel.LinesConfirm(model: InboxViewModel, confirm: JSONObject, locked: Boolean) {
    val c = LocalTheme.current.colors
    PickerCard(confirm.getString("title"), this::cancelCaptureLines) {
        Text(confirm.getString("message"), style = rnText(13, 400, 18), color = c.secondaryText, modifier = Modifier.padding(bottom = 12.dp))
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(8.dp)) {

            val canCreate = writable && !busy && (failedAction == null || failedAction == capture?.pending)
            DialogAction(confirm.getString("cancelLabel"), c.secondaryText, !locked, this@LinesConfirm::cancelCaptureLines)
            DialogAction(confirm.getString("oneTaskLabel"), c.tint, canCreate && capture?.pending == null, this@LinesConfirm::createCaptureOneTask)
            DialogAction(confirm.getString("confirmLabel"), c.tint, canCreate, this@LinesConfirm::createCaptureLines)
        }
    }
}

@Composable
internal fun DialogAction(label: String, color: Color, enabled: Boolean, onClick: () -> Unit) =
    Box(Modifier.heightIn(min = 44.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center) {
        Text(label, style = rnText(14, 600), color = color, modifier = Modifier.fade(if (enabled) 1f else 0.5f))
    }
