package tech.dongdongbh.mindwtr.pilot

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.GregorianCalendar
import java.util.UUID


data class FocusMenuIds(val defer: List<String>, val review: List<String>)


class FocusRowMenus(private val defer: JSONObject, private val review: JSONObject) {
    fun forRow(taskId: String, reviewDue: Boolean): FocusRowMenu? = when {
        reviewDue && review.has(taskId) -> FocusRowMenu.Review(review.getJSONObject(taskId))
        defer.has(taskId) -> FocusRowMenu.Defer(taskId, defer.getJSONObject(taskId))
        else -> null
    }
}


sealed class FocusRowMenu {
    abstract val label: String

    data class Review(val menu: JSONObject) : FocusRowMenu() {
        override val label: String get() = menu.menuObjects("options").first().getString("label")
    }

    data class Defer(val taskId: String, val menu: JSONObject) : FocusRowMenu() {
        override val label: String get() = menu.getString("title")
    }

    data class Custom(val taskId: String, val menu: JSONObject) : FocusRowMenu() {
        override val label: String get() = menu.getJSONObject("custom").getString("label")
    }
}


fun focusMenuIds(view: FocusView?): FocusMenuIds {
    val sections = view?.sections.orEmpty()
    fun rows(review: Boolean) = sections.flatMap { section -> if ((section.key == "reviewDue") == review) section.rows.map { it.id } else emptyList() }
        .toSet().toList().take(500)
    return FocusMenuIds(rows(review = false), rows(review = true))
}


fun focusRowActions(menus: FocusRowMenus?, task: TaskRow, reviewDue: Boolean, show: (FocusRowMenu) -> Unit): RowActions? =
    menus?.forRow(task.id, reviewDue)?.let { menu -> RowActions(longPressLabel = menu.label, longPress = { show(menu) }) }


private fun menusInput(deferIds: List<String>, reviewIds: List<String>) =
    JSONObject().put("deferIds", JSONArray(deferIds)).put("reviewIds", JSONArray(reviewIds))


internal fun InboxViewModel.readFocusRowMenus(ids: FocusMenuIds, apply: (FocusRowMenus) -> Unit) =
    background(emptyList(), { runtime -> runtime.menuRead("focusRowMenus", menusInput(ids.defer, ids.review).toString()) }) { reply, _ ->
        apply(FocusRowMenus(reply.getJSONObject("defer"), reply.getJSONObject("review")))
    }


internal fun deferSave(requestId: String, taskId: String, deferMenu: JSONObject, option: JSONObject): FailedAction {
    val toast = option.getJSONObject("toast")
    return FailedAction("taskDatesSave", requestId, JSONObject().put("taskId", taskId).put("base", deferMenu.getJSONObject("base"))
        .put("draft", option.getJSONObject("draft")).put("defer", JSONObject().put("refocus", false)).toString(),
        patch = mapOf("title" to toast.getString("title"), "message" to toast.getString("message")))
}


data class DatesToast(val title: String?, val message: String, val undoLabel: String?)


internal fun datesToast(action: FailedAction, reply: JSONObject): DatesToast? {
    if (!reply.optBoolean("changed")) return null
    val offer = reply.optJSONObject("toast")
    val message = action.patch["message"] ?: offer?.getString("message") ?: return null
    return DatesToast(action.patch["title"] ?: offer?.getString("title"), message, offer?.getString("undoLabel"))
}


internal fun datesUndo(saved: FailedAction): JSONObject =
    JSONObject().put("taskId", JSONObject(saved.title).getString("taskId")).put("undoOf", saved.id)


internal fun undoneDatesTask(action: FailedAction): String? =
    action.takeIf { it.kind == "taskDatesSave" }?.let { JSONObject(it.title) }?.takeIf { it.has("undoOf") }?.getString("taskId")


internal fun InboxViewModel.deferFocusTask(taskId: String, deferMenu: JSONObject, option: JSONObject) =
    menu.command(deferSave(UUID.randomUUID().toString(), taskId, deferMenu, option))


internal fun InboxViewModel.pickFocusDefer(open: FocusRowMenu.Custom, day: String) =
    background(emptyList(), { runtime ->
        runtime.menuRead("focusRowMenus", menusInput(listOf(open.taskId), emptyList()).put("day", day).toString()).getJSONObject("pick")
    }) { pick, _ ->
        val option = pick.optJSONObject("option")
        if (option == null) showToast(t("common.error"), pick.getString("issue"), "error", durationMs = 4_200)
        else deferFocusTask(open.taskId, open.menu, option)
    }


private fun pickerMillis(day: String?): Long? = pickerStart(day)?.let { (year, month, date) -> GregorianCalendar(year, month, date).timeInMillis }


@Composable
fun FocusRowMenuDialog(model: InboxViewModel, open: FocusRowMenu, close: (FocusRowMenu?) -> Unit) {
    when (open) {
        is FocusRowMenu.Review -> MenuAlert(open.menu.getString("title"), null, open.menu.menuObjects("options").map { option ->
            option.getString("label") to { model.menu.act("reviewAction", option.getJSONObject("action")) }
        }, open.menu.getString("cancel"), close)
        is FocusRowMenu.Defer -> MenuAlert(open.menu.getString("title"), open.menu.getString("message"), open.menu.menuObjects("options").map { option ->
            option.getString("label") to { model.deferFocusTask(open.taskId, open.menu, option) }
        } + (FocusRowMenu.Custom(open.taskId, open.menu).let { custom -> custom.label to { close(custom) } }), open.menu.getString("cancel"), close)
        is FocusRowMenu.Custom -> {
            val context = LocalContext.current
            val dark = LocalTheme.current.isDark
            val custom = open.menu.getJSONObject("custom")
            AppClock.jalali?.let { names ->
                return JalaliDayPicker(names, null, pickerDays(custom.getString("min"), custom.menuText("max")), { close(null) }) { day -> model.pickFocusDefer(open, day) }
            }
            val place = LocalDialogPlace.current
            DisposableEffect(open, dark, place) {
                val dialog = appDatePickerDialog(context, dark)
                pickerMillis(custom.getString("min"))?.let { dialog.datePicker.minDate = it }
                pickerMillis(custom.menuText("max"))?.let { dialog.datePicker.maxDate = it }
                dialog.setOnDateSetListener { _, year, month, day -> model.pickFocusDefer(open, pickedDay(year, month, day)) }
                dialog.setOnDismissListener { close(null) }
                dialog.showWithin(place)
                onDispose { dialog.setOnDismissListener(null); dialog.dismiss() }
            }
        }
    }
}


@Composable
private fun MenuAlert(title: String, message: String?, choices: List<Pair<String, () -> Unit>>, cancel: String, close: (FocusRowMenu?) -> Unit) =
    ThemedAlert(title, message, choices.map { (label, choose) -> AlertButton(label, "default") { close(null); choose() } } +
        AlertButton(cancel, "cancel") { close(null) }) { close(null) }
