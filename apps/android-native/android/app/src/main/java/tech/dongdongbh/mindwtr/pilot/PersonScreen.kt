package tech.dongdongbh.mindwtr.pilot

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal fun screensToKeep(shown: String, listed: MenuScreen?, personFrom: String?, visitingInbox: Boolean): Set<String> = buildSet {
    add(shown)
    if (listed == MenuScreen.Person) { add(MenuScreen.Person.name); personFrom?.let(::add) }
    if (visitingInbox) add("processing")
}

internal fun topicMove(taskId: String, after: JSONObject?): JSONObject =
    JSONObject().put("taskId", taskId).put("after", after?.getString("id") ?: JSONObject.NULL)

class PersonModel(private val menu: MenuModel) {
    var order by mutableStateOf<JSONObject?>(null); private set

    private var moving by mutableStateOf(false)
    private var reads = 0

    val name: String get() = menu.own("person").optString("person")

    val reordering: Boolean get() = menu.own("person").optBoolean("reordering")

    val movable: Boolean get() = order != null && !moving && menu.idle

    fun params(): JSONObject = JSONObject().put("person", name).put("order", menu.prefs.getString(PERSON_ORDER_KEY, null) ?: JSONObject.NULL)

    fun pageParams(): JSONObject = params().put("laterOpen", menu.prefs.getBoolean(PERSON_LATER_OPEN_KEY, false))

    fun toggleLater() {
        menu.prefs.edit().putBoolean(PERSON_LATER_OPEN_KEY, !menu.prefs.getBoolean(PERSON_LATER_OPEN_KEY, false)).apply()
        menu.reload()
    }

    fun reorder(on: Boolean) = menu.editOwn("person") { put("reordering", on) }

    fun readOrder() { if (!moving) request(null) }

    fun move(taskId: String, after: JSONObject?) {
        moving = true
        request(topicMove(taskId, after))
    }

    fun closeOrder() {
        reads += 1
        order = null
        moving = false
    }

    private fun request(move: JSONObject?) {
        val mine = ++reads
        var kept = move == null
        val input = params().apply { move?.let { put("move", it) } }.toString()
        menu.whenIdle {
            menu.shell.background(emptyList(), { runtime -> runtime.menuRead("personOrder", input) }, always = {
                if (mine == reads) {
                    moving = false
                    if (!kept) readOrder()
                }
            }) { reply, _ ->
                if (move != null) {
                    kept = true
                    menu.prefs.edit().putString(PERSON_ORDER_KEY, reply.getString("order")).apply()
                    menu.refresh()
                }
                if (mine == reads) order = reply
            }
        }
    }
}


@Composable
fun PersonPage(model: InboxViewModel) = with(model.menu) {
    val listState = rememberSaveable(saver = LazyListState.Saver) { LazyListState() }
    val shown = page ?: return
    val reorder = shown.view.optJSONObject("reorder")
    if (reorder != null && person.reordering) return TopicOrderScreen(model, shown)
    PullToRead(Modifier.fillMaxSize(), { done -> refresh(done) }) {
        LazyColumn(Modifier.fillMaxSize().testTag("person-page"), state = listState, contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 16.dp)) {
            items(shown.items, key = { it.key }) { item ->
                when (item.type) {
                    "section" -> Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) { GroupHeading(model, item.json) }
                        reorder?.takeIf { item.json.getString("id") == "discuss" }?.let {
                            Box(Modifier.padding(top = 4.dp)) { ReorderToggle(model, it.getString("label"), it.getString("screenHint")) { person.reorder(true) } }
                        }
                    }
                    "empty" -> Text(item.json.getString("message"), style = rnText(14, 400, 20), color = LocalTheme.current.colors.secondaryText,
                        modifier = Modifier.padding(start = 6.dp, end = 6.dp, top = 2.dp, bottom = 10.dp))
                    else -> item.row?.let { TaskRowItem(model, it, status = RowStatus.Icon, details = true) }
                }
            }
            if (shown.items.size < shown.total) item(key = "more") { MoreRow(model) }
        }
    }
}


@Composable
private fun TopicOrderScreen(model: InboxViewModel, shown: MenuPage) {
    val person = model.menu.person
    val order = person.order
    val items = remember(order) { order?.menuObjects("items").orEmpty() }
    LaunchedEffect(shown) { person.readOrder() }
    DisposableEffect(person) { onDispose { person.closeOrder() } }
    BackHandler(enabled = model.failedAction == null) { person.reorder(false) }
    Column(Modifier.fillMaxSize().background(LocalTheme.current.colors.bg).testTag("person-topic-order")) {
        ReorderHeader(order?.getString("title").orEmpty(), "person-topic-order-done") { person.reorder(false) }
        ReorderTaskList(order, items, person.movable, null, Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp), person::move)
    }
}
