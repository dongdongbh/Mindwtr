package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject

internal enum class SettleGoal { Keep, Close }

internal data class OpenDraft(val session: String, val unsaved: Boolean, val blocked: Boolean)

internal class PaneSettle(
    private val draft: () -> OpenDraft?,
    private val busy: () -> Boolean,
    private val save: () -> Unit,
    private val close: () -> Unit,
    private val whenIdle: (() -> Unit) -> Unit,
    private val log: (SettleGoal, String) -> Unit,
) {
    private class Waiting(val session: String, val goal: SettleGoal, val refused: () -> Unit, val then: () -> Unit)

    private var waiting: Waiting? = null
    private var refusedSession: String? = null

    fun request(goal: SettleGoal, refused: () -> Unit = {}, then: () -> Unit) {
        val open = draft() ?: return then()
        val saving = waiting?.takeIf { it.session == open.session }
        when {
            open.blocked -> refused()
            saving != null -> {
                waiting = Waiting(open.session, goal, refused, then)
                saving.refused()
            }
            !open.unsaved -> {
                if (goal == SettleGoal.Close) close()
                then()
            }
            busy() -> whenIdle { request(goal, refused, then) }
            else -> {
                waiting = Waiting(open.session, goal, refused, then)
                save()
            }
        }
    }

    fun keeps(session: String?): Boolean = waiting?.let { it.session == session && it.goal == SettleGoal.Keep } == true

    fun saved(session: String?): (() -> Unit)? {
        refusedSession = null
        val done = waiting?.takeIf { it.session == session } ?: return null
        waiting = null
        log(done.goal, "saved")
        return { whenIdle(done.then) }
    }

    fun refused(session: String?) {
        val stopped = waiting?.takeIf { it.session == session } ?: return
        waiting = null
        refusedSession = session
        log(stopped.goal, "refused")
        stopped.refused()
    }

    fun closed() {
        val dropped = waiting
        waiting = null
        refusedSession = null
        dropped?.refused?.invoke()
    }

    fun wasRefused(session: String?): Boolean = session != null && refusedSession == session
}


internal val EDITOR_OWNED_KINDS = setOf("saveDraft", "resetChecklist") + EDITOR_MENU_KINDS + ATTACHMENT_KINDS

internal fun FailedAction.touches(taskId: String, projectId: String): Boolean {
    val ids = listOf(taskId, projectId).filter { it.isNotEmpty() }
    val texts = listOf(id, title) + patch.values.filterNotNull()
    return kind !in EDITOR_OWNED_KINDS && ids.any { wanted -> texts.any { wanted in it } }
}


internal data class SavedRevision(val taskId: String, val before: String, val after: String) {
    private fun renewed(value: Any?): Any? = when (value) {
        is JSONObject -> JSONObject().also { next ->
            val ownsRow = value.opt("taskId") == taskId || value.opt("id") == taskId
            for (name in value.keys()) {
                val item = value.get(name)
                next.put(name, if (item == before && (name == taskId || (ownsRow && name == "taskRevision"))) after else renewed(item))
            }
        }
        is JSONArray -> JSONArray().also { next -> for (index in 0 until value.length()) next.put(renewed(value.get(index))) }
        else -> value
    }

    fun applied(args: Array<out Any?>): Array<out Any?> = args.map { arg ->
        when {
            arg == before && taskId in args -> after
            arg is String && arg.startsWith("{") && taskId in arg && before in arg -> renewed(JSONObject(arg)).toString()
            else -> arg
        }
    }.toTypedArray()
}
