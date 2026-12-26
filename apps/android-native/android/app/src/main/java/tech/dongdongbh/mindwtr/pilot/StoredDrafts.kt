package tech.dongdongbh.mindwtr.pilot

import androidx.compose.runtime.Composable
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

private const val SHOWN_TEXT = 4_000


internal class KeptDraft(val messageKey: String, val text: String, val use: (() -> Unit)?, val settle: () -> Unit)


private fun JSONObject.strings(name: String): Map<String, String> =
    optJSONObject(name)?.let { values -> values.keys().asSequence().associateWith { values.getString(it) } }.orEmpty()

private fun JSONObject.textOrNull(name: String): String? = if (isNull(name)) null else optString(name)

private fun JSONArray?.items(): List<JSONObject> = this?.let { list -> List(list.length()) { list.getJSONObject(it) } }.orEmpty()

private fun plain(literal: String?): String = literal?.let { JSONTokener(it).nextValue() as? String }.orEmpty()

private fun List<String?>.lines(): String = filterNotNull().map { it.trim() }.filter { it.isNotEmpty() }.distinct().joinToString("\n")


internal fun EditorDrafts.unsaved(): List<String> = keys().filter { key -> read(key)?.let(::hasUnsavedEdits) == true }.sortedByDescending { file(it).lastModified() }


internal fun hasUnsavedEdits(draft: JSONObject): Boolean = runCatching {
    val edited = draft.strings("edited")
    val bases = draft.strings("bases")
    val seen = draft.optJSONObject("seen")
    val opened = { field: String -> bases[field]?.let(::plain) ?: seen?.optJSONObject("draft")?.optString(field) }
    val resolved = draft.strings("resolved")
    val changed = { list: String, from: String, same: (String, String) -> Boolean, seenBase: String? ->
        draft.textOrNull(list)?.takeIf { it.isNotEmpty() }?.let { now -> (draft.textOrNull(from) ?: seenBase)?.let { !same(it, now) } ?: true } == true
    }
    !draft.isNull("pending") || draft.optJSONArray("edits").items().isNotEmpty() || draft.optString("checklistAdd").isNotBlank()
        || !draft.textOrNull("waitingFor").isNullOrBlank()
        || edited.any { (field, value) -> value != bases[field] }
        || draft.strings("inputs").any { (field, text) -> text != (resolved[field] ?: opened(field)) }
        || changed("checklist", "checklistFrom", ::sameChecklist, seen?.optJSONArray("checklistBase")?.toString())
        || changed("attachments", "attachmentsFrom", ::sameAttachments, null)
}.getOrDefault(true)


internal fun typedText(draft: JSONObject): String {
    val edited = draft.strings("edited")
    val bases = draft.strings("bases")
    val before = draft.optJSONObject("seen")
    val title = edited["title"]?.let(::plain) ?: before?.optJSONObject("draft")?.optString("title")
    val texts = listOf("description", "location").filter { edited[it] != bases[it] }.map { plain(edited[it]) }
    val inputs = draft.strings("inputs").filter { (field, text) -> text != plain(bases[field]) }.values
    val oldRows = (draft.textOrNull("checklistFrom")?.let(::JSONArray) ?: before?.optJSONArray("checklistBase")).items().map { it.getString("title") }.toSet()
    val rows = draft.textOrNull("checklist")?.takeIf { it.isNotEmpty() }?.let(::JSONArray).items().map { it.getString("title") }.filter { it !in oldRows }
    val waiting = draft.optJSONArray("edits").items().mapNotNull { checklistEditOf(it.getString("edit")) }.map { it.optString("text").ifBlank { it.optString("title") } }
    return (listOf(title) + texts + inputs + rows + waiting + draft.optString("checklistAdd") + draft.textOrNull("waitingFor")).lines()
}


internal fun TaskEditor.overwritesNewer(fresh: EditorModel): Boolean {
    val typed = patch.keys + TYPED_FIELDS.filter(::unresolved)
    val field = (typed - TOKEN_FIELDS.toSet()).any { name ->
        val now = fresh.draft[name] ?: "null"
        now != (bases[name] ?: model.draft[name] ?: "null") && now != if (name in TYPED_FIELDS && unresolved(name)) draftLiteral(input(name)) else edited[name]
    }
    val waiting = pending.any { checklistEditOf(it.edit) == null } && fresh.taskRevision != model.taskRevision
    return field || waiting || (checklist != null && renamedInBoth(checklistFrom ?: model.checklistBase, checklist, fresh.checklistBase))
}

private fun renamedInBoth(before: String, mine: String, theirs: String): Boolean {
    val titles = { list: String -> JSONArray(list).items().associate { it.getString("id") to it.getString("title") } }
    val (old, typed, now) = listOf(titles(before), titles(mine), titles(theirs))
    return old.any { (id, title) -> typed[id].let { it != null && it != title && now[id] != null && now[id] != title && now[id] != it } }
}


private val INBOX_TEXT = listOf("title", "description", "assignedTo")

private fun InboxProcessing.typedDraft(): JSONObject = JSONObject(view.getJSONObject("draft").toString()).also { draft ->
    edits.mapNotNull { it.optJSONObject("edit") }.filter { it.optString("type") == "set" }.forEach { draft.put(it.getString("field"), it.get("value")) }
}

private fun JSONObject.trimmed(name: String): String = textOrNull(name).orEmpty().trim()

private fun InboxProcessing.typedFields(task: JSONObject?): List<String> {
    val before = view.optJSONObject("session")?.optJSONObject("opened") ?: task
    val draft = typedDraft()
    return INBOX_TEXT.filter { draft.trimmed(it) != before?.trimmed(it).orEmpty() }
}

internal val InboxProcessing.holdsText: Boolean get() = losesText || typed || edits.any { it.optJSONObject("edit")?.optString("type") in setOf("set", "setExtraAction") }

internal fun InboxProcessing.overwritesNewer(task: JSONObject): Boolean {
    val opened = view.optJSONObject("session")?.optJSONObject("opened") ?: return false
    val draft = typedDraft()
    return typedFields(task).any { task.trimmed(it) != opened.trimmed(it) && task.trimmed(it) != draft.trimmed(it) }
}

internal fun InboxProcessing.alreadySaved(task: JSONObject): Boolean {
    val draft = typedDraft()
    return !losesText && typedFields(task).all { task.trimmed(it) == draft.trimmed(it) }
}

internal fun InboxProcessing.typedText(task: JSONObject?): String {
    val draft = typedDraft()
    val actions = draft.optJSONArray("extraActions") ?: JSONArray()
    return (listOf(draft.trimmed("title")) + typedFields(task).map { draft.trimmed(it) } + draft.trimmed("delegateWho") + draft.trimmed("nextAction")
        + List(actions.length()) { actions.getString(it) } + refused.values.map { it.text }
        + edits.mapNotNull { it.optJSONObject("edit")?.takeIf { edit -> edit.optString("type") == "setExtraAction" }?.optString("value") }).lines()
}


@Composable
internal fun KeptDraftAlert(model: InboxViewModel) {
    val kept = model.keptDrafts.firstOrNull() ?: return
    ThemedAlert(t("taskRecovery.title"), listOf(t(kept.messageKey), if (kept.text.length > SHOWN_TEXT) kept.text.take(SHOWN_TEXT) + "..." else kept.text).filter { it.isNotEmpty() }.joinToString("\n\n"), listOfNotNull(
        kept.use?.let { AlertButton(t("process.keptTextUse"), "default", "kept-draft-use") { model.useKeptDraft(kept) } },
        AlertButton(t("process.keptTextCopy"), "default", "kept-draft-copy") { model.copyKeptDraft(kept) },
        AlertButton(t("taskRecovery.discardDraft"), "destructive", "kept-draft-discard") { model.settleKeptDraft(kept) },
    ), onDismiss = {})
}
