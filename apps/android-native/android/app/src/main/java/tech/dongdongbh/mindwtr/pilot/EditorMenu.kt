package tech.dongdongbh.mindwtr.pilot

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID


internal val RECURRENCE_FIELDS = setOf("recurrence", "preserveChecklistOnRepeat", "recurrenceStrategy", "recurrenceRRule", "showFutureRecurrence")


val EDITOR_MENU_KINDS = setOf("taskEditorAction")

internal const val COMPLETE_AFTER_SAVE = "complete"
internal const val DUPLICATE_AFTER_SAVE = "duplicate"


internal enum class EditorMenuAction(val danger: Boolean = false) {
    Checklist, LayoutHelp, CopyLink, CopyId, Share, Duplicate, Promote, ConvertToAction, ConvertToSection, Skip, Cancel(danger = true), Delete(danger = true)
}


internal fun editorMenuActions(readOnly: Boolean, reference: Boolean, hasProject: Boolean, canSkip: Boolean, canCancel: Boolean,
                               checklist: Boolean = false): List<EditorMenuAction> =
    listOf(EditorMenuAction.CopyLink, EditorMenuAction.CopyId) + if (readOnly) emptyList() else listOfNotNull(
        EditorMenuAction.Share, EditorMenuAction.Duplicate, EditorMenuAction.Promote,
        EditorMenuAction.ConvertToAction.takeIf { reference }, EditorMenuAction.ConvertToSection.takeIf { hasProject },
        EditorMenuAction.Checklist.takeIf { checklist }, EditorMenuAction.LayoutHelp, EditorMenuAction.Skip.takeIf { canSkip },
        EditorMenuAction.Cancel.takeIf { canCancel },
        EditorMenuAction.Delete,
    )


internal fun runSavedAction(whenIdle: (() -> Unit) -> Unit, readRevision: ((String?) -> Unit) -> Unit, send: (String) -> Unit, ran: () -> Unit) =
    whenIdle { readRevision { revision -> whenIdle { revision?.let(send); ran() } } }


data class SavedAction(val kind: String, val title: String?)


class EditorMenuModel(private val shell: InboxViewModel) {

    var open by mutableStateOf(false)

    var promoteTitle by mutableStateOf<String?>(null)

    var expand by mutableStateOf(false)

    var expandBlocked by mutableStateOf<String?>(null)

    var layoutHelp by mutableStateOf(false)

    private val expandedFrom = mutableMapOf<String, String?>()

    internal fun choose(action: EditorMenuAction, context: Context) {
        open = false
        val editor = shell.editor ?: return
        when (action) {
            EditorMenuAction.Checklist -> shell.revealChecklist()
            EditorMenuAction.LayoutHelp -> layoutHelp = true
            EditorMenuAction.CopyLink -> shell.copyTaskReference(context, editor.id, link = true)
            EditorMenuAction.CopyId -> shell.copyTaskReference(context, editor.id, link = false)
            EditorMenuAction.Share -> share(context, editor)

            EditorMenuAction.Duplicate -> afterSaving(editor, DUPLICATE_AFTER_SAVE, null)

            EditorMenuAction.Promote ->
                if (JSONArray(editor.checklistNow).length() > 0) openPromote(editor) else promote(editor.text("title"))

            EditorMenuAction.ConvertToAction -> shell.editFields(mapOf("status" to "next"))
            EditorMenuAction.ConvertToSection -> afterSaving(editor, "convertToSection", null)

            EditorMenuAction.Skip -> sendWithDraft(editor.session, "skip")
            EditorMenuAction.Cancel -> sendWithDraft(editor.session, "cancel")

            EditorMenuAction.Delete -> afterSaving(editor, "delete", null)
        }
    }


    internal fun label(action: EditorMenuAction, editor: TaskEditor): String = when (action) {
        EditorMenuAction.Checklist -> t("task.addChecklistItem")
        EditorMenuAction.LayoutHelp -> t("taskEdit.editorLayoutHelpLabel")
        EditorMenuAction.CopyLink -> t("task.copyTaskLink")
        EditorMenuAction.CopyId -> t("task.copyTaskId")
        EditorMenuAction.Share -> t("common.share")
        EditorMenuAction.Duplicate -> t("taskEdit.duplicateTask")
        EditorMenuAction.Promote -> t("task.createProjectFromTask")
        EditorMenuAction.ConvertToAction -> t("reference.convertToAction")
        EditorMenuAction.ConvertToSection -> t("task.convertToSection")
        EditorMenuAction.Skip -> t("task.skipOccurrence")
        EditorMenuAction.Cancel -> editor.model.cancelLabel
        EditorMenuAction.Delete -> t("common.delete")
    }


    private fun openPromote(editor: TaskEditor) {
        promoteTitle = editor.text("title")
        expand = false
        expandBlocked = null
        val input = JSONObject().put("id", editor.id).put("taskRevision", editor.model.taskRevision)
            .put("draft", JSONObject(draftJson(editor.fullDraft()))).put("checklist", JSONArray(editor.checklistNow))
        shell.background(emptyList(), { runtime -> runtime.menuRead("taskChecklistProjectBlock", input.toString()) }) { reply, _ ->
            if (promoteTitle != null) expandBlocked = reply.menuText("blocked").orEmpty()
        }
    }


    fun promote(title: String) {
        promoteTitle = null
        shell.editor?.let { afterSaving(it, if (expand) "expandChecklist" else "promote", title.trim()) }
        expand = false
    }


    fun closed() {
        open = false
        promoteTitle = null
        expand = false
        layoutHelp = false
    }


    fun completeAfterSave(editor: TaskEditor) = afterSaving(editor, COMPLETE_AFTER_SAVE, null)

    private fun afterSaving(editor: TaskEditor, kind: String, title: String?) {
        if (!editor.dirty && !shell.editsPending) return dispatch(editor.id, editor.model.taskRevision, kind, title)
        shell.saveEditorThen(SavedAction(kind, title))
    }

    private fun dispatch(taskId: String, taskRevision: String, kind: String, title: String?) = when (kind) {
        COMPLETE_AFTER_SAVE -> {
            if (shell.editor?.id == taskId) shell.closeEditor()
            shell.complete(taskId, taskRevision, askNext = true)
        }
        DUPLICATE_AFTER_SAVE -> {
            if (shell.editor?.id == taskId) shell.closeEditor()
            shell.menu.board.duplicate(taskId)
        }
        else -> send(taskId, taskRevision, JSONObject().put("kind", kind).apply { title?.let { put("title", it) } })
    }


    fun saved(id: String, action: SavedAction, ran: () -> Unit): Unit = runSavedAction({ then -> shell.menu.whenIdle { shell.paneSettle.asWaitingStep(then) } },
        readRevision = { use ->
            var revision: String? = null
            if (!shell.tryPerform(finished = { use(revision) }) { runtime -> revision = shell.taskRevision(runtime, id) }) use(null)
        },
        send = { revision ->
            shell.logLine("Native Android action ran after save releaseCheck=v1.4.1/android-after-save-action", "action" to action.kind)
            dispatch(id, revision, action.kind, action.title)
        }, ran)

    private fun sendWithDraft(session: String, kind: String) {
        if (shell.failedAction != null) return
        shell.submitChecklistAdd()
        shell.whenEdited(session) { editor -> send(editor.id, editor.model.taskRevision, JSONObject().put("kind", kind).put("save", editorActionSave(editor))) }
    }

    fun deleteRow(taskId: String, taskRevision: String): Unit =
        shell.settleOpenTask(taskId, SettleGoal.Act) { send(taskId, taskRevision, JSONObject().put("kind", "delete")) }

    private fun send(taskId: String, taskRevision: String, kind: JSONObject) {
        val requestId = UUID.randomUUID().toString()
        val input = JSONObject(kind.toString()).put("requestId", requestId).put("taskId", taskId).put("taskRevision", taskRevision)
        run(FailedAction("taskEditorAction", taskId, input.toString(), requestId = requestId))
    }


    fun run(action: FailedAction) = shell.perform(action) { runtime ->
        val input = JSONObject(action.title)
        val reply = runtime.menuCommand("taskEditorAction", input.toString())
        shell.acknowledged(action)
        shell.ui { done(input, reply) }
    }


    private fun done(input: JSONObject, reply: JSONObject) {
        val taskId = input.getString("taskId")
        val revision = input.getString("taskRevision")
        when (input.getString("kind")) {
            "promote" -> {
                shell.showToast(t("common.success"), t(if (reply.optBoolean("reused")) "task.promoteToProjectMoved" else "task.promoteToProjectCreated"), "success")
                shell.closeEditor()
                openProjectUnlessTheUserGoesOn(reply)
            }

            "expandChecklist" -> {

                val fields = JSONObject().put("releaseCheck", "v1.3.8/native-checklist-to-project").put("outcome", reply.optString("outcome"))
                shell.anyTime({ it.logLine("Native checklist expanded into a project releaseCheck=v1.3.8/native-checklist-to-project", fields) }, {})
                expandedFrom[input.getString("requestId")] = shell.editor?.takeIf { it.id == taskId }?.text("projectId")?.takeIf { it.isNotEmpty() }
                shell.closeEditor()
                shell.showToast(t("common.success"), t("task.promoteToProjectCreated"), "success", t("common.undo"), 5200) {
                    send(taskId, revision, JSONObject().put("kind", "expandChecklistUndo").put("expandRequestId", input.getString("requestId")))
                }
                openProjectUnlessTheUserGoesOn(reply)
            }


            "expandChecklistUndo" -> shell.openSavedTask(taskId, expandedFrom.remove(input.getString("expandRequestId")))
            "convertToSection" -> {

                val fields = JSONObject().put("releaseCheck", "v1.3.8/native-convert-to-section").put("outcome", reply.optString("outcome"))
                shell.anyTime({ it.logLine("Native task converted to a section releaseCheck=v1.3.8/native-convert-to-section", fields) }, {})
                shell.closeEditor()
                shell.showToast(t("common.success"), t("task.convertToSectionCreated"), "success")
            }
            "delete" -> {
                if (shell.editor?.id == taskId) shell.closeEditor()
                shell.showToast(t("common.notice"), t("list.taskDeleted"), "info", t("common.undo"), 5200) {
                    send(taskId, revision, JSONObject().put("kind", "deleteUndo").put("deleteRequestId", input.getString("requestId")))
                }
            }
            "cancel" -> {
                shell.closeEditor()
                reply.optJSONObject("cancellation")?.let { cancelled ->
                    val undo = cancelled.getString("undoLabel").takeIf { cancelled.optBoolean("undoEnabled") }
                    shell.showToast(t("common.notice"), cancelled.getString("message"), "info", undo, 5200) {
                        send(taskId, revision, JSONObject().put("kind", "cancelUndo").put("cancelRequestId", input.getString("requestId")))
                    }
                }
            }
            "skip" -> shell.closeEditor()
        }
    }


    private fun openProjectUnlessTheUserGoesOn(reply: JSONObject) {
        val projectId = reply.getString("projectId")
        if (!shell.paneSettle.goesOn) shell.menu.whenIdle { shell.menu.openProjects(projectId) }
    }

    private fun share(context: Context, editor: TaskEditor) = shell.perform { runtime ->
        val input = JSONObject().put("id", editor.id).put("taskRevision", editor.model.taskRevision)
            .put("draft", JSONObject(draftJson(editor.fullDraft()))).put("checklist", JSONArray(editor.checklistNow))
        val content = runtime.menuRead("taskShare", input.toString())
        shell.ui {
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, content.getString("message"))
            content.menuText("title")?.let { send.putExtra(Intent.EXTRA_SUBJECT, it) }
            context.startActivity(Intent.createChooser(send, null))
        }
    }
}


internal fun editorActionSave(editor: TaskEditor): JSONObject = JSONObject().put("base", JSONObject(draftJson(editor.base))).put("patch", JSONObject(draftJson(editor.patch)))
    .put("scheduleBase", editor.model.scheduleBase ?: JSONObject())
    .apply {

        if (editor.patch.keys.any { it in RECURRENCE_FIELDS }) editor.model.recurrenceBase?.let { put("recurrenceBase", it) }
        editor.checklistSave.takeIf { it.isNotEmpty() }?.let { put("checklist", JSONObject(it)) }
        editor.attachmentsSave.takeIf { it.isNotEmpty() }?.let { put("attachments", JSONObject(it)) }
    }


@Composable
fun EditorMoreButton(model: InboxViewModel, editor: TaskEditor) = with(model) {
    val c = LocalTheme.current.colors
    val label = t("common.more")
    Box(Modifier.size(44.dp).clickable(enabled = !busy, role = Role.Button) { editorMenu.open = true }
        .semantics { contentDescription = label }.testTag("editor-more"), contentAlignment = Alignment.Center) {
        Icon(Lucide.MoreHorizontal, null, tint = c.tint, modifier = Modifier.size(24.dp))
    }
    EditorMenuCard(model, editor)
    PromoteDialog(model)
}


@Composable
private fun MenuOverlay(dismiss: () -> Unit, content: @Composable () -> Unit) {
    MindwtrDialog(onDismissRequest = dismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        (LocalView.current.parent as? DialogWindowProvider)?.window?.setDimAmount(0f)
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.4f)).tapOutside(dismiss).paneImePadding()
            .semantics { testTagsAsResourceId = true }, contentAlignment = Alignment.Center) { content() }
    }
}


@Composable
private fun EditorMenuCard(model: InboxViewModel, editor: TaskEditor) = with(model) {
    if (!editorMenu.open) return
    val c = LocalTheme.current.colors
    val context = LocalContext.current
    val actions = editorMenuActions(editor.readOnly, editor.text("status") == "reference", editor.text("projectId").isNotEmpty(),
        editor.model.canSkipOccurrence, editor.model.canCancel, editor.view.sections.any { "checklist" in it.fields })
    val maxHeight = (LocalConfiguration.current.screenHeightDp * 0.82f).dp
    MenuOverlay({ editorMenu.open = false }) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.width(220.dp).heightIn(max = maxHeight).clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape)
            .pointerInput(Unit) { detectTapGestures { } }.verticalScroll(rememberScrollState()).padding(vertical = 8.dp).testTag("editor-menu")) {
            for (action in actions) {
                val label = editorMenu.label(action, editor)
                Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button) { editorMenu.choose(action, context) }
                    .semantics { contentDescription = label }.padding(horizontal = 16.dp, vertical = 10.dp), contentAlignment = Alignment.CenterStart) {
                    Text(label, style = rnText(14, 600), color = if (action.danger) c.danger else c.text)
                }
            }
        }
    }
}


@Composable
private fun PromoteDialog(model: InboxViewModel) = with(model) {
    val title = editorMenu.promoteTitle ?: return
    val theme = LocalTheme.current
    val c = theme.colors
    MenuOverlay({ editorMenu.promoteTitle = null }) {
        val shape = RoundedCornerShape(12.dp)
        Column(Modifier.padding(20.dp).fillMaxWidth().clip(shape).background(c.cardBg).rnBorder(1.dp, c.border, shape).pointerInput(Unit) { detectTapGestures { } }
            .padding(16.dp).testTag("promote-dialog")) {


            Text(t("task.createProjectFromTask"), style = rnText(16, 700), color = c.text, modifier = Modifier.padding(bottom = 12.dp).semantics { heading() })
            Text(t("projects.projectName"), style = rnText(14, 400), color = c.text)
            val inputShape = RoundedCornerShape(10.dp)
            val name = t("projects.projectName")
            BasicTextField(title, { editorMenu.promoteTitle = it }, enabled = !busy, singleLine = true, textStyle = rnText(16, 400).copy(color = c.text),
                cursorBrush = SolidColor(c.tint), modifier = Modifier.fillMaxWidth().clip(inputShape).background(c.inputBg)
                    .rnBorder(1.dp, c.border, inputShape).padding(horizontal = 12.dp, vertical = 10.dp).semantics { contentDescription = name }.testTag("promote-title"))
            val blocked = editorMenu.expandBlocked
            val expandLabel = t("task.expandChecklist")
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(expandLabel, style = rnText(14, 400), color = c.text, modifier = Modifier.weight(1f))

                val dark = isSystemInDarkTheme()
                val props = RnSwitchProps((if (dark) Color.White else Color.Black).copy(alpha = 0.3f), theme.switchThumb(true, true, dark).copy(alpha = 0.3f))
                Box(Modifier.testTag("promote-expand")) {
                    RnSwitch(editorMenu.expand, !busy && blocked != null && (blocked.isEmpty() || editorMenu.expand), expandLabel, props) { editorMenu.expand = !editorMenu.expand }
                }
            }
            Text(t(if (editorMenu.expand) "task.expandChecklistDescription" else "task.keepChecklistDescription"), style = rnText(14, 400), color = c.secondaryText,
                modifier = Modifier.padding(vertical = 12.dp))
            if (!blocked.isNullOrEmpty()) Text(blocked, style = rnText(14, 400), color = c.secondaryText, modifier = Modifier.testTag("promote-expand-blocked"))
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) {
                Box(Modifier.heightIn(min = 44.dp).clickable(enabled = !busy, role = Role.Button) { editorMenu.promoteTitle = null }.padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center) { Text(t("common.cancel"), style = rnText(14, 400), color = c.secondaryText) }
                val ready = !busy && title.isNotBlank() && !(editorMenu.expand && blocked != "")
                Box(Modifier.heightIn(min = 44.dp).clickable(enabled = ready, role = Role.Button) { editorMenu.promote(title) }.padding(horizontal = 10.dp)
                    .testTag("promote-confirm"), contentAlignment = Alignment.Center) {
                    Text(t("task.createProjectFromTask"), style = rnText(14, 400), color = c.tint.copy(alpha = if (ready) 1f else 0.5f))
                }
            }
        }
    }
}


internal fun copyText(context: Context, text: String): Boolean = runCatching {
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Mindwtr", text))
}.isSuccess

internal fun InboxViewModel.copyTaskReference(context: Context, taskId: String, link: Boolean) {
    val text = if (link) "${BuildConfig.URL_SCHEME}://open?task=${Uri.encode(taskId)}" else taskId
    val copied = copyText(context, text)
    showToast(null, t(if (copied) "list.taskCopied" else "list.taskCopyFailed"), if (copied) "success" else "error")
}
