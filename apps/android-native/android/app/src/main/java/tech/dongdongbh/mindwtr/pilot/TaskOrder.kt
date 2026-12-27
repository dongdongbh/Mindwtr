package tech.dongdongbh.mindwtr.pilot

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal fun choosesTaskOrder(view: JSONObject?, sortBy: String): Boolean = sortBy == "manual" || view?.has("taskOrder") == true

internal fun taskOrderMove(taskId: String, after: JSONObject?, orderToken: String): JSONObject = JSONObject().put("type", "move")
    .put("taskId", taskId).put("after", after?.getString("id") ?: JSONObject.NULL).put("expected", orderToken)

class TaskOrderModel(private val menu: MenuModel) {
    private val shell get() = menu.shell

    var order by mutableStateOf<JSONObject?>(null); private set

    private var moving by mutableStateOf(false)
    private var source: JSONObject? = null
    private var reads = 0

    val movable: Boolean get() = order != null && !moving && menu.idle

    fun read(from: JSONObject) {
        source = from
        val mine = ++reads
        menu.whenIdle {
            if (mine == reads) shell.background(emptyList(), { runtime -> runtime.menuRead("savedFilterTaskOrder", JSONObject().put("source", from).toString()) },
                always = { if (mine == reads) moving = false }) { reply, _ -> if (mine == reads) order = reply.optJSONObject("order") }
        }
    }

    fun readAgain() { source?.let(::read) }

    fun close() {
        reads += 1
        source = null
        order = null
        moving = false
    }

    fun use(list: JSONObject, on: Boolean) = change(list, JSONObject().put("type", if (on) "activate" else "deactivate"))

    private fun change(list: JSONObject, change: JSONObject) = menu.command("savedFilterTaskOrder", JSONObject().put("source", list).put("change", change))

    fun move(taskId: String, after: JSONObject?) {
        val from = source ?: return
        val token = order?.getString("orderToken") ?: return
        moving = true
        change(from, taskOrderMove(taskId, after, token))
    }
}


@Composable
fun TaskOrderScreen(model: InboxViewModel, source: JSONObject, shown: Any?, modifier: Modifier, onDone: () -> Unit) {
    val taskOrder = model.menu.taskOrder
    val order = taskOrder.order
    val items = remember(order) { order?.menuObjects("items").orEmpty() }
    LaunchedEffect(shown) { taskOrder.read(source) }
    DisposableEffect(taskOrder) { onDispose { taskOrder.close() } }
    BackHandler(enabled = model.failedAction == null, onBack = onDone)
    Column(modifier.background(LocalTheme.current.colors.bg).testTag("saved-filter-task-order")) {
        ReorderHeader(order?.getString("title").orEmpty(), "saved-filter-task-order-done", onDone)
        ReorderTaskList(order, items, taskOrder.movable, null, Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp), taskOrder::move)
    }
}
