package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject

internal enum class SettleGoal { Act, Keep, Close }

internal data class OpenDraft(val session: String, val taskId: String, val unsaved: Boolean, val blocked: Boolean)

sealed interface UserStep {
    data class Link(val target: String) : UserStep
    data class Menu(val action: SavedAction) : UserStep
}

internal typealias WaitingStep = (ran: () -> Unit) -> Unit

internal class SettledSteps(private val whenIdle: (() -> Unit) -> Unit, private val steps: List<WaitingStep>) {
    fun run() = runFrom(0)

    private fun runFrom(index: Int) {
        val step = steps.getOrNull(index) ?: return
        whenIdle { step { runFrom(index + 1) } }
    }
}

internal class PaneSettle(
    private val draft: () -> OpenDraft?,
    private val busy: () -> Boolean,
    private val save: () -> Unit,
    private val close: () -> Unit,
    private val whenIdle: (() -> Unit) -> Unit,
    private val renewRevision: (() -> Unit) -> Unit,
    private val runChosen: (taskId: String, step: UserStep, ran: () -> Unit) -> Unit,
    private val keepChosen: () -> Unit,
    private val dropSavedStep: () -> Unit,
    private val log: (SettleGoal, String) -> Unit,
) {
    private class Step(val goal: SettleGoal, val refused: () -> Unit, val then: () -> Unit)

    private class Waiting(val session: String, val acts: List<Step>, val next: Step?) {
        val steps: List<Step> get() = acts + listOfNotNull(next)
        val goal: SettleGoal get() = steps.first().goal

        fun plus(step: Step) = if (step.goal == SettleGoal.Act) Waiting(session, acts + step, next) else Waiting(session, acts, step)

        fun withoutNext() = if (acts.isEmpty()) null else Waiting(session, acts, null)
    }

    private class Chosen(val session: String, val taskId: String, val step: UserStep)

    private var waiting: Waiting? = null
    private var chosen: Chosen? = null
    private var refusedSession: String? = null

    fun chosen(session: String?): UserStep? = chosen?.takeIf { it.session == session }?.step

    fun choose(session: String, step: UserStep?) {
        val open = draft()?.takeIf { it.session == session } ?: return
        if (chosen(session) == step) return
        chosen = step?.let { Chosen(session, open.taskId, it) }
        val passed = waiting?.takeIf { step is UserStep.Link && it.session == session }?.next
        if (passed != null) waiting = waiting?.withoutNext()
        keepChosen()
        passed?.refused?.invoke()
    }

    private fun leavesTheLink(session: String, goal: SettleGoal) {
        if (goal != SettleGoal.Act && chosen(session) is UserStep.Link) choose(session, null)
    }

    fun request(goal: SettleGoal, refused: () -> Unit = {}, then: () -> Unit) {
        val open = draft() ?: return then()
        val step = Step(goal, refused, then)
        val saving = waiting?.takeIf { it.session == open.session }
        when {
            open.blocked -> refused()
            saving != null -> {
                waiting = saving.plus(step)
                leavesTheLink(open.session, goal)
                if (goal != SettleGoal.Act) saving.next?.refused?.invoke()
            }
            !open.unsaved -> {
                if (goal == SettleGoal.Close) close()
                then()
            }
            busy() -> {
                leavesTheLink(open.session, goal)
                whenIdle { request(goal, refused, then) }
            }
            else -> {
                waiting = Waiting(open.session, emptyList(), null).plus(step)
                leavesTheLink(open.session, goal)
                save()
            }
        }
    }

    fun keeps(session: String?, unasked: Boolean = false): Boolean =
        waiting?.takeIf { it.session == session }?.let { it.goal != SettleGoal.Close } ?: (unasked && chosen(session) == null)

    fun saved(session: String?, passed: WaitingStep? = null): SettledSteps? {
        refusedSession = null
        val picked = chosen?.takeIf { it.session == session }?.also { chosen = null }?.let { pick -> { ran: () -> Unit -> runChosen(pick.taskId, pick.step, ran) } }
        val done = waiting?.takeIf { it.session == session }
        if (done != null) {
            waiting = null
            log(done.goal, "saved")
        }
        val acts = done?.acts.orEmpty().mapIndexed { index, act ->
            { ran: () -> Unit -> if (index == 0) { act.then(); ran() } else renewRevision { act.then(); ran() } }
        }
        val next = done?.next?.let { next -> { ran: () -> Unit -> request(next.goal, next.refused, next.then); ran() } }
        return (acts + listOfNotNull(picked ?: passed, next)).takeIf { it.isNotEmpty() }?.let { SettledSteps(whenIdle, it) }
    }

    fun refused(session: String?, tryAgain: Boolean = false) {
        if (!tryAgain) dropSavedStep()
        if (!tryAgain && session != null) choose(session, null)
        val stopped = waiting?.takeIf { it.session == session } ?: return
        waiting = null
        refusedSession = session
        log(stopped.goal, "refused")
        stopped.steps.forEach { it.refused() }
    }

    fun closed() {
        val dropped = waiting
        waiting = null
        chosen = null
        refusedSession = null
        dropped?.steps?.forEach { it.refused() }
    }

    fun wasRefused(session: String?): Boolean = session != null && refusedSession == session
}


internal class AfterSave(
    private val settle: PaneSettle,
    private val close: (settle: Boolean) -> Unit,
    private val follow: (JSONObject) -> Unit,
    private val runMenu: (String, SavedAction, () -> Unit) -> Unit,
) {
    private fun chosen(taskId: String, owner: TaskEditor?, link: JSONObject?): WaitingStep? =
        owner?.afterSave?.let { action -> { ran -> runMenu(taskId, action, ran) } } ?: link?.let { target -> { ran -> follow(target); ran() } }

    fun nothingToSave(open: TaskEditor, kept: Boolean) {
        val steps = settle.saved(open.session, chosen(open.id, open, linkAfterSave(open, open, previewCompletion = false)))
        if (!kept) close(true)
        steps?.run()
    }

    fun taskKept(owner: TaskEditor?, kept: TaskEditor, renew: () -> Unit) {
        val steps = settle.saved(kept.session, chosen(kept.id, owner, linkAfterSave(owner, kept, previewCompletion = false)))
        renew()
        steps?.run()
    }

    fun taskClosed(taskId: String, owner: TaskEditor?, open: TaskEditor?, previewCompletion: Boolean) {
        val steps = settle.saved(owner?.session, chosen(taskId, owner, linkAfterSave(owner, open, previewCompletion)))
        close(false)
        steps?.run()
    }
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
