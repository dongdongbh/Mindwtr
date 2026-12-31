package tech.dongdongbh.mindwtr.pilot

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.dropWhile
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import tech.dongdongbh.mindwtr.pilot.core.CoreHost
import tech.dongdongbh.mindwtr.pilot.core.debugProperty
import java.io.File
import java.io.FileOutputStream
import java.util.UUID


data class MetaPart(
    val kind: String, val text: String, val detail: Boolean, val dotColor: String? = null, val tone: String? = null,
    val overflow: Int = 0, val done: Int = 0, val of: Int = 0, val spoken: String? = null,
)

data class RowSwipe(val target: String, val label: String, val icon: String)

data class RowMeta(
    val parts: List<MetaPart>, val priority: String?, val statusLabel: String?, val canFocus: Boolean,
    val swipe: RowSwipe, val rtl: Boolean, val accessibilityLabel: String, val hasDescription: Boolean = false, val description: String? = null,

    val statusHidden: Boolean = false,

    val validUntil: Long? = null,
    val relativeScheduleDates: Boolean = false,
    val ageLabel: String? = null,
) {

    val statusControl: String? get() = statusLabel?.takeUnless { statusHidden }

    fun shownAge(details: Boolean): String? = ageLabel?.takeIf { details && it.isNotEmpty() }
}


data class TaskRow(
    val id: String,
    val title: String,
    val status: String,
    val isFocusedToday: Boolean,
    val meta: RowMeta,
    val revealLabel: String? = null,
    val laterToday: Boolean = false,
    val taskRevision: String = "",

    val focusBlockedLabel: String? = null,
)

enum class Screen(val label: String) { Inbox("tab.inbox"), Focus("tab.next"), Projects("nav.projects") }


data class FailedAction(
    val kind: String,
    val id: String,
    val title: String = "",
    val base: Map<String, String?> = emptyMap(),
    val patch: Map<String, String?> = emptyMap(),
    val requestId: String = "",
    val attachments: String = "",
)


private fun withRequestId(action: FailedAction, owed: FailedAction?) =
    owed?.takeIf { it.copy(requestId = "") == action } ?: action.copy(requestId = UUID.randomUUID().toString())


private val FEED_LISTS = mapOf("calendar" to "calendar", "weeklyReview" to "weekly", "dailyReview" to "daily")
internal val UPDATE_REFUSALS = listOf("STALE_REVISION", "INVALID_INPUT", "TASK_NOT_FOUND")

internal fun taskIsGone(failure: Throwable) = failure.message?.startsWith("TASK_NOT_FOUND") == true


private const val REREAD_COVERED_MS = 1_000L

private val STALE_SHOWN = setOf("saveDraft", "update", "calendarCreate", "manageEditor", "completeUndo", "inboxDecisionUndo", "taskCompletedAt")

private val REFUSABLE = setOf("complete", "completeUndo", "inboxDecisionUndo", "update", "saveDraft", "resetChecklist", "saveSearch", "inboxCommit", "inboxSkip", "capture", "captureLines", "capturePicker") + MENU_KINDS + CAPTURE_MODAL_KINDS + ATTACHMENT_KINDS + EDITOR_MENU_KINDS + PROJECT_DETAIL_KINDS


internal fun refusedUnwritten(kind: String?, message: String) =
    message.startsWith("STALE_REVISION") || (kind in REFUSABLE && UPDATE_REFUSALS.any { message.startsWith(it) })
        || (kind in setOf("completeUndo", "inboxDecisionUndo") && message.startsWith("ACTION_FAILED"))

internal fun currentChecklistEdit(edit: JSONObject, checklist: String): JSONObject? {
    if (!edit.has("itemId")) return edit
    val items = JSONArray(checklist)
    val index = (0 until items.length()).firstOrNull { items.getJSONObject(it).getString("id") == edit.getString("itemId") } ?: return null
    val sent = JSONObject(edit.toString()).apply { remove("itemId"); remove("step") }
    if (edit.getString("kind") != "move") return sent.put("index", index)
    val to = index + edit.getInt("step")
    return if (to in 0 until items.length()) sent.put("from", index).put("to", to) else null
}

internal fun projectSectionFolds(prefs: SharedPreferences, projectId: String): JSONArray =
    GroupCollapse.axis(prefs, "all", "project:$projectId", 200).let { ids ->
        JSONArray().apply { for (index in 0 until ids.length()) ids.getString(index).takeIf { it.isNotBlank() && it.length <= 500 }?.let(::put) }
    }

internal fun toggleProjectSectionFold(prefs: SharedPreferences, projectId: String, sectionId: String) =
    GroupCollapse.toggle(prefs, "all", "project:$projectId", sectionId)

private fun JSONObject.metaPart(): MetaPart = MetaPart(
    getString("kind"), getString("text"), getBoolean("detail"), text("dotColor"), text("tone"),
    optInt("overflowCount"), optInt("completed"), optInt("total"), text("accessibilityLabel"),
)

private fun JSONObject.text(name: String) = if (!has(name) || isNull(name)) null else getString(name)


fun toastDurationMs(toast: JSONObject?, action: String?): Long =
    toast?.takeIf { it.has("durationMs") && !it.isNull("durationMs") }?.getLong("durationMs") ?: if (action != null) 5_200 else 3_200

internal fun toastStays(action: String?, touchExploration: Boolean): Boolean = action != null && touchExploration


fun json(values: Map<String, String?>): String =
    JSONObject().apply { values.forEach { (name, value) -> put(name, value ?: JSONObject.NULL) } }.toString()


fun JSONObject.taskRow() = getJSONObject("meta").let { meta ->
    TaskRow(getString("id"), getString("title"), getString("status"), getBoolean("isFocusedToday"),
        RowMeta(meta.getJSONArray("parts").let { parts -> List(parts.length()) { parts.getJSONObject(it).metaPart() } },
            meta.text("priority"), meta.text("statusLabel"), meta.getBoolean("canFocus"),
            meta.getJSONObject("swipe").let { RowSwipe(it.getString("target"), it.getString("label"), it.getString("icon")) },
            meta.getString("textDirection") == "rtl", meta.getString("accessibilityLabel"),
            !meta.text("descriptionPreview").isNullOrEmpty(), meta.optJSONObject("description")?.toString(), meta.optBoolean("statusHidden"),
            meta.takeIf { it.has("validUntil") && !it.isNull("validUntil") }?.getLong("validUntil"), meta.optBoolean("relativeScheduleDates"),
            meta.text("ageLabel")),
        text("revealLabel"), getBoolean("laterToday"), optString("taskRevision"), text("focusBlockedLabel"))
}


fun JSONObject.taskRows(): List<TaskRow> = getJSONArray("rows").let { items ->
    List(items.length()) { index -> items.getJSONObject(index).taskRow() }
}


internal class EditorDrafts(private val dir: File) {
    private var seenBy: Pair<EditorModel, File>? = null

    fun file(key: String) = File(dir, "editor-$key.json")
    fun read(key: String): JSONObject? = runCatching { JSONObject(file(key).readText()) }.getOrNull()?.also { state ->
        state.put("seen", runCatching { JSONObject(File(dir, state.getString("seenFile")).readText()) }.getOrNull())
    }
    fun write(key: String, state: JSONObject, model: EditorModel?) {
        val before = seenBy
        if (model != null && before?.first !== model) {
            val file = File(dir, "seen-${UUID.randomUUID()}.json")
            write(file, model.seen)
            seenBy = model to file
        }
        write(file(key), state.put("seenFile", seenBy?.second?.name.takeIf { model != null }))
        if (seenBy !== before) before?.second?.delete()
    }
    private fun write(file: File, value: JSONObject) {
        dir.mkdirs()
        val partial = File(dir, "${file.name}.partial")
        FileOutputStream(partial).use { out -> out.write(value.toString().toByteArray()); out.fd.sync() }
        check(partial.renameTo(file)) { "Cannot save the editor draft" }
    }
    fun delete(key: String) {
        file(key).delete()
        seenBy?.second?.delete()
        seenBy = null
    }

    fun tidy(open: String?, unopened: File) {
        keys().forEach { key ->
            val draft = read(key)
            if (draft == null) WaitingDrafts.setAside(file(key), unopened) else if (key != open && !hasUnsavedEdits(draft)) file(key).delete()
        }
        val kept = keys().flatMap { listOf(file(it).name, read(it)?.optString("seenFile")) }
        dir.listFiles()?.forEach { if (it.name !in kept) it.delete() }
    }

    fun keys(): List<String> = dir.listFiles().orEmpty().mapNotNull { DRAFT_FILE.matchEntire(it.name)?.groupValues?.get(1) }

    private companion object {
        val DRAFT_FILE = Regex("editor-(.+)\\.json")
    }
}

private const val PAGE = 50

const val RELATIVE_AMOUNT = "relativeAmount"

const val WAITING_PROMPT = "waitingFor"

private const val SUGGESTIONS = 4

private const val SYNC_FALLBACK_MS = 3_000L

private const val DRAFTS_SAFE_MS = 5_000L

private const val TYPING_PAUSE_MS = 1_000L

private const val ARCHIVE_RETENTION_MS = 15 * 60 * 1000L


internal fun archiveRetentionRun(awaitQuiet: () -> Unit, active: () -> Boolean, editor: () -> Boolean, project: () -> Boolean, busy: () -> Boolean,
    send: (Boolean) -> String): String? {
    awaitQuiet()
    return if (active()) send(editor() || project() || busy()) else null
}


private const val SPLASH_CAP_MS = 10_000L

private const val VIEW_WINDOW = 100


private class Stepped(val view: EditorModel, val checklist: String?, val focusId: String?)


private data class Depth(val focus: Map<String, Int>, val project: String?, val projectItems: Int, val controls: String)


private class Lists(val focus: FocusView?, val projects: ProjectsView?, val projectId: String?, val project: ProjectDetail?, val areas: AreaFilter)


class InboxViewModel(app: Application, private val saved: SavedStateHandle) : AndroidViewModel(app) {
    private val sandboxRequest = Workspace.decide(Workspace.store(app), ProcessCoreHost.booted, { Workspace.begin(app) }, { Workspace.restart(app) },
        refused = { reason -> Log.w(CoreHost.TAG, "Native Android sandbox request not used reason=$reason releaseCheck=v1.3.9/native-sandbox") })
    private val sandboxed = Workspace.sandbox

    init {
        if (!Workspace.savedStateFits(saved.get<String>(Workspace.SAVED_WORKSPACE_KEY), sandboxed)) saved.keys().toList().forEach { saved.remove<Any?>(it) }
        saved[Workspace.SAVED_WORKSPACE_KEY] = Workspace.marker(sandboxed)
    }

    var loading by mutableStateOf(true); private set

    var slowStart by mutableStateOf(false); private set
    var writable by mutableStateOf(false); private set
    var busy by mutableStateOf(false); private set
    private val replacedErrors = ReplacedErrorLog(android.os.SystemClock::uptimeMillis)
    private var rawError by mutableStateOf<String?>(null)
    var error: String?
        get() = rawError
        private set(value) {
            rawError = value
            if (value != null && !Workspace.hostStopped) userMessage(value)
        }

    internal fun userMessage(raw: String): String = shownText(errorMessage(raw))
    internal fun userMessage(failure: Throwable): String = shownText(errorMessage(failure))

    private fun shownText(shown: ErrorMessage): String {
        shown.replacedCode?.takeIf(replacedErrors::due)?.let {
            logLine("Native Android error message replaced releaseCheck=v1.4.1/android-error-message-localized", "code" to it)
        }
        return shown.text
    }


    var capture by mutableStateOf<CaptureDraft?>(null); private set
    var failedAction by mutableStateOf<FailedAction?>(null); private set


    private val harnessStart = debugProperty("start_tab")

    var screen by mutableStateOf(Screen.entries.firstOrNull { it.name == saved.get<String>("screen") }
        ?: if (harnessStart == "inbox") Screen.Inbox else Screen.Focus); private set
    var focus by mutableStateOf<FocusView?>(null); private set


    var focusRevision by mutableStateOf(""); private set
    var projects by mutableStateOf<ProjectsView?>(null); private set
    var expandedProjects by mutableStateOf(emptySet<String>()); private set

    var openProjectId by mutableStateOf(saved.get<String>("project")); private set
    var projectReturn = projectReturnOf(saved.get<String>("projectReturn")); private set
    var project by mutableStateOf<ProjectDetail?>(null); private set
    private val prefs = Workspace.viewPrefs(app, sandbox = sandboxed)

    var focusView by mutableStateOf(FocusViewState.read(prefs)); private set

    var projectsView by mutableStateOf(ProjectsViewState.read(prefs)); private set

    var projectTagFilter by mutableStateOf(saved.get<String>("projectTagFilter") ?: ALL_PROJECT_TAGS); private set

    var projectTagFilterOpen by mutableStateOf(saved.get<Boolean>("projectTagFilterOpen") == true); private set

    var projectShowCompleted by mutableStateOf(prefs.getString(PROJECT_SHOW_COMPLETED_KEY, null) == "true"); private set

    var checklistHideDone by mutableStateOf(prefs.getString(CHECKLIST_HIDE_DONE_KEY, null) == "true"); private set

    fun toggleChecklistHideDone() {
        checklistHideDone = !checklistHideDone
        prefs.edit().putString(CHECKLIST_HIDE_DONE_KEY, checklistHideDone.toString()).apply()
    }

    var projectCompletedCollapsed by mutableStateOf(true); private set

    var areaFilter by mutableStateOf<AreaFilter?>(null); private set

    var areaSheet by mutableStateOf(false); private set

    var statusMenu by mutableStateOf<TaskRow?>(null); private set

    var destinationFor by mutableStateOf<TaskRow?>(null); private set
    var destinationQuery by mutableStateOf(""); private set
    var destinationPicker by mutableStateOf<JSONObject?>(null); private set

    var datesSheet by mutableStateOf<JSONObject?>(null); private set
    var datesPicker by mutableStateOf<String?>(null)
    private var datesFor: String? = null
    var toast by mutableStateOf<Toast?>(null); private set
    private val screenReaderListener = android.view.accessibility.AccessibilityManager.TouchExplorationStateChangeListener { running ->
        if (!running && toast?.action != null) expireToast(actionTimeout(toastDurationMs(null, toast?.action)))
    }

    var projectDraft by mutableStateOf(saved.get<String>("projectDraft") ?: ""); private set
    var projectAreaId by mutableStateOf(saved.get<String>("projectAreaId")); private set
    var projectRequestId by mutableStateOf(saved.get<String>("projectRequestId") ?: UUID.randomUUID().toString()); private set


    var editor by mutableStateOf<TaskEditor?>(null); private set
    private val drafts = EditorDrafts(Workspace.dir(app, "editor", sandboxed))
    private val unopenedDrafts = Workspace.dir(app, "unopened-drafts", sandboxed)
    private val waitingDrafts = WaitingDrafts(Workspace.store(app, WaitingDrafts.STORE_KEY), Workspace.marker(sandboxed))

    private var editorKey: String? = saved.get<String>("editorKey")

    private var pendingSave: FailedAction? = null

    private var saveQueued = false

    var taskBeside by mutableStateOf(false)
        private set

    private var rereadOwed = false

    fun placeTaskBeside(beside: Boolean) {
        if (taskBeside == beside) return
        taskBeside = beside
        if (beside && rereadOwed) rereadTaskBeside()
    }

    fun showsBeside(taskId: String) = taskBeside && editor?.id == taskId

    internal val paneSettle = PaneSettle(
        draft = { editor?.let { open ->
            val unsaved = !open.readOnly && (open.dirty || editsPending)
            OpenDraft(open.session, open.id, unsaved, open.previewCompletionSeq != null || (failedAction != null && (unsaved || failedAction?.kind == "saveDraft")))
        } },
        busy = { busy },
        save = ::saveEditor,
        close = { closeEditor() },
        whenIdle = { then -> menu.whenIdle(then) },
        renewRevision = ::renewSavedRevision,
        runChosen = ::runChosen,
        keepChosen = { editor?.let(::keepEditor) },
        log = { goal, outcome ->
            val fields = JSONObject().put("releaseCheck", "v1.4.1/android-pane-settle").put("goal", goal.name.lowercase()).put("outcome", outcome).put("beside", taskBeside)
            anyTime({ it.logLine("Native Android open task settled before the next step releaseCheck=v1.4.1/android-pane-settle", fields) }, {})
        },
    )

    private fun runChosen(taskId: String, step: UserStep, ran: () -> Unit) = when (step) {
        is UserStep.Menu -> editorMenu.saved(taskId, step.action, ran)
        is UserStep.Link -> {
            this@InboxViewModel.logLine("Native Android action ran after save releaseCheck=v1.4.1/android-after-save-action", "action" to "link")
            followTaskTarget(JSONObject(step.target))
            ran()
        }
    }

    internal fun leaveTask(then: () -> Unit): Unit = paneSettle.request(SettleGoal.Close, then = then)

    internal fun leaveScreens(then: () -> Unit): Unit = leaveTask { leaveProcessing(then) }

    var suggestions by mutableStateOf<Map<String, EditorSuggestions>>(emptyMap()); private set

    var conflict by mutableStateOf(false); private set

    var taskView by mutableStateOf<JSONObject?>(null); private set

    var taskViewNote by mutableStateOf<String?>(null); private set
    private var taskViewDepth = VIEW_WINDOW

    var checklistFocus by mutableStateOf<String?>(null); private set

    var search by mutableStateOf(saved.get<String>("search")?.let(SearchState::restore)); private set

    var searchView by mutableStateOf<SearchView?>(null); private set

    var highlightTaskId by mutableStateOf<String?>(null); private set
    private var highlightList by mutableStateOf<String?>(null)
    private var highlightJob: Job? = null

    var processing by mutableStateOf<InboxProcessing?>(null); private set
    private val processingStore = ProcessingStore(Workspace.dir(app, "process-inbox", sandboxed))
    private val captureStore = CaptureStore(Workspace.dir(app, "capture", sandboxed))
    private val snapshots = File(app.filesDir, "snapshots")

    var processingMode by mutableStateOf(readProcessingMode(prefs)); private set

    val menu = MenuModel(this, saved, prefs, Workspace.dir(app, "menu", sandboxed))

    val sandbox = SandboxSwitch(this)

    val lock = AppLock(this)

    val captureModal = CaptureModalModel(this, saved, Workspace.dir(app, "capture-modal", sandboxed))

    val prompts = StartupPromptsModel(this)

    val ai = AIActionsModel(this)

    val attachments = AttachmentsModel(this)

    val editorMenu = EditorMenuModel(this)

    val projectDetails = ProjectDetailsModel(this)

    val pomodoro = PomodoroModel(this)

    val nextAction: NextActionPromptModel = NextActionPromptModel(command = { menu.command("projectNextAction", it) },
        toast = { title, message -> showToast(title, message, "error", durationMs = 4200) },


        openEditor = { taskId -> menu.whenIdle { openEditor(taskId, "task") } })

    val completedAt = CompletedAtModel(this)


    val entries = EntryRouter(this, File(app.noBackupFilesDir, "entries"), SharedFileStager(File(app.cacheDir, "shared-entries"), ContentSharedFileSource(app)))

    var leaveApp by mutableStateOf(false); internal set
    @Volatile internal var host: CoreHost? = null
        private set
    private var attaches = 0
    private val main = Handler(Looper.getMainLooper())
    private val started = SystemClock.uptimeMillis()

    private val voiceThreads = java.util.concurrent.Executors.newCachedThreadPool { work -> Thread(work, "mindwtr-voice-ui") }


    val voice = CaptureVoice(
        call = { name, input -> (host ?: error("No core host")).voiceRequest(name, input.toString()) },
        io = { work -> voiceThreads.execute(work) },
        ui = ::ui,
        notice = ::showVoiceNotice,


        saved = { reply -> finishCapture(JSONObject(reply.toString()).put("kind", "saved").apply { if (!has("next")) put("next", "close") }) },
        later = { delayMs, run -> main.postDelayed(run, delayMs) },
    )


    var voiceAlert by mutableStateOf<Pair<String, String>?>(null); private set
    fun dismissVoiceAlert() { voiceAlert = null }

    private fun showVoiceNotice(notice: VoiceNotice) {
        when (notice) {
            is VoiceNotice.Toast -> showToast(t(notice.titleKey), t(notice.messageKey), durationMs = 4200)
            is VoiceNotice.Alert -> voiceAlert = t(notice.titleKey) to t(notice.messageKey)
            is VoiceNotice.Core -> showToast(notice.notice)
        }
    }


    internal fun coreHost(): CoreHost? = host

    internal suspend fun captureAutocomplete(text: String, caret: Int, selectionEnd: Int): JSONObject? {
        val runtime = host ?: return null
        val input = JSONObject().put("text", text).put("caret", caret).put("selectionEnd", selectionEnd).toString()
        delay(120)
        return runCatching { withContext(Dispatchers.IO) { runtime.quickCaptureAutocomplete(input) } }.getOrNull()
    }


    data class SyncBadge(val state: String, val color: String?)
    var syncBadge by mutableStateOf(badgeOf(ProcessCoreHost.syncState)); private set

    var syncActive by mutableStateOf(ProcessCoreHost.syncState?.optBoolean("active") == true); private set
    var syncCycles by mutableIntStateOf(ProcessCoreHost.syncState?.optInt("cycles") ?: 0); private set

    private var syncContent = ProcessCoreHost.syncState?.optInt("contentRevision") ?: 0

    private val syncListener: (JSONObject) -> Unit = { event -> ui { syncEvent(event) } }

    private var gmailShown: String? = null

    private fun badgeOf(event: JSONObject?) = SyncBadge(event?.optString("badge")?.ifEmpty { null } ?: "hidden", event?.takeUnless { it.isNull("color") }?.optString("color"))


    private fun syncEvent(event: JSONObject) {
        when (event.optString("type")) {
            "sync" -> {
                syncBadge = badgeOf(event)
                syncActive = event.optBoolean("active")
                val cycles = event.optInt("cycles")
                val content = event.optInt("contentRevision", syncContent + 1)
                if (cycles != syncCycles && content != syncContent) {
                    syncCycles = cycles
                    syncContent = content

                    menu.whenIdle { if (writable) refreshAll(synced = true) }
                } else {


                    syncCycles = cycles
                    if (menu.list == "settings") menu.settings.refresh()
                }
            }

            "hostStopped" -> if (error == null) error = event.getString("message")
            "calendarFeed" -> if (menu.list == FEED_LISTS[event.optString("slot")]) menu.whenIdle { if (writable) menu.refresh() }
            "toast" -> showToast(event, event.optString("action").ifEmpty { null }) { if (event.optString("open") == "sync") menu.openSyncSettings() }

            "gmailStatus" -> event.optJSONObject("status")?.let { status ->
                menu.settings.gmail.statusChanged(status)
                gmailCycleToShow(gmailShown, status)?.let { at -> gmailShown = at; menu.whenIdle { if (writable) refreshAll(synced = true) } }
            }
        }
    }


    var resumes by mutableIntStateOf(0); private set


    fun appState(state: String) {
        active = state == "active"
        if (state == "active") resumes += 1

        if (state == "background") keepLastRoute(force = true)
        ProcessCoreHost.appState(state)

        if (state == "active") pomodoro.refresh(planAlarms = true)

        if (state == "active" && resumes > 1 && menu.list == "calendar") menu.calendarFeed("calendar")
        if (state == "active") runArchiveRetention()
    }


    @Volatile private var active = false
    private val retentionRunning = java.util.concurrent.atomic.AtomicBoolean(false)


    private fun runArchiveRetention() {
        val runtime = host ?: return
        if (!active || busy || failedAction != null || !retentionRunning.compareAndSet(false, true)) return
        val askedAt = SystemClock.uptimeMillis()
        Thread({
            try {
                val outcome = archiveRetentionRun({ runtime.awaitQuiet(askedAt) { !active } }, { active }, { editor != null }, { openProjectId != null },
                    { busy }) { runtime.archiveRetention(it).optString("outcome") }
                if (outcome == "purged") ui { menu.whenIdle { if (writable) { refreshAll(); rereadTaskBeside() } } }
            } catch (failure: Throwable) {
                Log.w(CoreHost.TAG, "Native Android archive retention failed ${failureForLog(failure)}")
            } finally {
                retentionRunning.set(false)
            }
        }, "mindwtr-archive-retention").start()
    }


    private fun focused(target: Screen) {
        if (target == Screen.Projects && menu.screen == null && menu.quickView == "calendar") menu.calendarFeed("calendar")
    }


    suspend fun askNotifications(): Boolean {
        ProcessCoreHost.remindersStarted.await()
        return ProcessCoreHost.askNotifications()
    }

    override fun onCleared() {
        ProcessCoreHost.unlistenSync(syncListener)
        accessibility()?.removeTouchExplorationStateChangeListener(screenReaderListener)
        main.removeCallbacks(rereadWhenUncovered)
        entries.close()
        routeWrites.shutdown()
        prompts.shutdown()
        super.onCleared()
    }


    private val freshStart = saved.get<Boolean>("started") != true

    private var routeReady = false
    private var keptRoute: String? = null

    private val routeWrites = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "mindwtr-last-route") }

    private val routeAgeMs by lazy { if (BuildConfig.DEBUG) debugProperty("session_age_ms").toLongOrNull() ?: 0L else 0L }

    init {
        saved["started"] = true
        ProcessCoreHost.listenSync(syncListener)
        accessibility()?.addTouchExplorationStateChangeListener(screenReaderListener)
        viewModelScope.launch { while (true) { kotlinx.coroutines.delay(ARCHIVE_RETENTION_MS); runArchiveRetention() } }
        saved["projectRequestId"] = projectRequestId
        val at = depth()
        val named = WaitingDrafts.open { draft ->
            waitingDrafts.drafts[draft]?.takeIf { value ->
                when (draft) {
                    "editorKey" -> drafts.read(value as String) != null
                    "capturing" -> captureStore.read() != null
                    "captureModal" -> captureModal.hasDraft
                    else -> processingStore.read() != null
                }
            }
        }.let { stored -> if (waitingDrafts.brokeTheStart) emptyMap<String, Any>().also { setAsideDrafts(stored); holdDrafts(it) } else stored }
        named.forEach { (draft, value) -> saved[draft] = value }
        val storedProcessing = processingStore.read { failure ->
            Log.w(CoreHost.TAG, "Stored Process Inbox item not readable ${failure.javaClass.simpleName}")
            WaitingDrafts.setAside(processingStore.file, unopenedDrafts)
        }
        for ((file, readable) in listOf(captureStore.file to (captureStore.read() != null), captureModal.file to captureModal.hasDraft))
            if (file.exists() && !readable) WaitingDrafts.setAside(file, unopenedDrafts)
        val unsavedTasks = drafts.unsaved()
        val found = WaitingDrafts.open { draft ->
            when (draft) {
                "editorKey" -> unsavedTasks.firstOrNull().takeIf { saved.get<String>("editorKey")?.let(drafts::read) == null }
                "capturing" -> saved.get<Boolean>("capturing") != true && captureStore.read()?.holdsText == true
                "captureModal" -> saved.get<Boolean>("captureModal") != true && captureModal.holdsText
                else -> saved.get<Boolean>("processing") != true && storedProcessing?.holdsText == true
            }
        }
        found.forEach { (draft, value) -> saved[draft] = value }
        val resumed = named + found
        if (found.isNotEmpty()) waitingDrafts.hold(resumed)
        editorKey = saved.get<String>("editorKey")
        val savedDraft = editorKey?.let(drafts::read)
        drafts.tidy(editorKey, unopenedDrafts)
        if (savedDraft == null) keepKey(null)

        val reopenProcessing = storedProcessing?.takeIf { saved.get<Boolean>("processing") == true || (!it.hidden && it.failedToLeave) }
        val stoppedFlow = storedProcessing?.takeIf { "processing" in resumed || (reopenProcessing != null && it.reopens) }
            ?.takeIf { "processing" in found || (!it.hidden && it.canResume) }


        val storedCapture = captureStore.read()
        val reopenCapture = storedCapture?.takeIf { saved.get<Boolean>("capturing") == true || it.pending != null }
        val asked = WaitingDrafts.open { draft ->
            when (draft) {
                "editorKey" -> editorKey
                "capturing" -> reopenCapture != null
                "captureModal" -> captureModal.reopens
                else -> stoppedFlow != null
            }
        }
        val waitForOwedSave = { runtime: CoreHost, pending: ProcessCoreHost.PendingFailure ->
            ui { host = runtime; restore(pending, storedProcessing, storedCapture); holdDrafts(WaitingDrafts.open { draft -> asked[draft].takeUnless { isOpen(draft) } }); keepRoutes() }
        }

        main.postDelayed({ if (holdSplash()) { slowStart = true; host?.let { logSlowStart(it, "read") } } }, SPLASH_CAP_MS)
        Thread({
            try {

                debugProperty("boot_delay_ms").toLongOrNull()?.let(Thread::sleep)
                val runtime = ProcessCoreHost.get(getApplication(), prefs.getString(LANGUAGE_KEY, null), sandboxRequest)
                if (!Workspace.settled(Workspace.store(getApplication()), sandboxRequest, sandboxed, ProcessCoreHost.isSandbox(runtime)) {
                    Log.w(CoreHost.TAG, "Native Android sandbox request not used reason=worker-booted releaseCheck=v1.3.9/native-sandbox")
                    Workspace.restart(getApplication())
                }) return@Thread

                applyDeviceChoices(runtime, prefs)
                applySyncedChoices(runtime, prefs)

                lock.boot(runtime)
                ProcessCoreHost.failure?.let { pending -> waitForOwedSave(runtime, pending); return@Thread }

                val lastRoute = if (freshStart && harnessStart.isEmpty() && entries.head == null && resumed.isEmpty()) runCatching { runtime.sessionRestoreRead().optJSONObject("route") }
                    .onFailure { Log.w(CoreHost.TAG, "Last screen not read ${failureForLog(it)}") }.getOrNull() else null

                val lists = try {
                    read(runtime, at, screen)
                } catch (failure: Throwable) {

                    ProcessCoreHost.failure?.let { pending -> waitForOwedSave(runtime, pending); return@Thread }
                    throw failure
                }

                val sheet = runCatching { menu.readSheet(runtime) }.getOrNull()

                if (resumed.isNotEmpty()) waitingDrafts.startOpening()
                val read = readDrafts(runtime, savedDraft, stoppedFlow)
                if (found.isNotEmpty()) runtime.logLine("Native Android unsaved text found at the start releaseCheck=v1.4.2/android-unsaved-text-kept",
                    JSONObject().put("releaseCheck", "v1.4.2/android-unsaved-text-kept").put("editor", "editorKey" in found)
                        .put("capture", "capturing" in found || "captureModal" in found).put("processing", "processing" in found)
                        .put("asked", read.asks).put("later", unsavedTasks.count { it != editorKey }))
                if (named.isNotEmpty()) runtime.logLine("Native Android drafts resumed after Restart releaseCheck=v1.4.1/android-restart-keeps-drafts",
                    JSONObject().put("releaseCheck", "v1.4.1/android-restart-keeps-drafts").put("editor", read.editor?.isSuccess == true)
                        .put("capture", "capturing" in named || "captureModal" in named).put("processing", read.flow?.isSuccess == true).put("kept", read.unread.isNotEmpty()))
                ui {
                    host = runtime; showLists(lists, ++issued); writable = true; loading = false

                    if (screen == Screen.Focus && lists.focus == null) refreshFocus()
                    if (screen == Screen.Projects && lists.projects == null) refreshProjects()
                    if (slowStart) logSlowStart(runtime, "boot")


                    ProcessCoreHost.aboutStartup(runtime)
                    prompts.start(runtime)

                    voice.refreshDefault()
                    if (screen != Screen.Inbox) ProcessCoreHost.startDeferredSync()
                    main.postDelayed({ ProcessCoreHost.startDeferredSync("boot-timeout") }, SYNC_FALLBACK_MS)
                    val unread = showDrafts(read)

                    pumpEdits()

                    runArchiveRetention()
                    if (stoppedFlow == null) { if (reopenProcessing != null) resumeProcessing(reopenProcessing) else keepProcessing(null) }
                    if (reopenCapture != null) resumeCapture(reopenCapture) else captureStore.delete()

                    menu.start(sheet)
                    captureModal.resume()
                    waitingDrafts.opened(unread)
                    if ("editorKey" in unread) keepKey(null)
                    main.postDelayed(waitingDrafts::openedSafely, DRAFTS_SAFE_MS)

                    if (entries.head == null) lastRoute?.let { entries.openRestored(it.getString("pathname"), it.optJSONObject("params") ?: JSONObject()) }
                    keepRoutes()

                    menu.settings.transfer.leftover()
                    search?.let { current ->
                        readSearch()

                        current.submitted?.let { name -> if (failedAction == null) saveSearchAction(current, name).let { failedAction = it; sendSaveSearch(it) } }
                    }
                }
            } catch (failure: Throwable) {
                Log.e(CoreHost.TAG, "Core boot failed", failure)

                ui {
                    holdDrafts(asked)
                    error = failure.message ?: failure.javaClass.simpleName
                    loading = false
                }
            }
        }, "mindwtr-startup").start()
    }


    fun holdSplash(): Boolean {

        if (!splashGone) splashGone = slowStart || !(loading || writable && failedAction == null && error == null && menu.firstPagePending)
        return !splashGone
    }
    private var splashGone = false


    private fun logSlowStart(runtime: CoreHost, stage: String) {
        val context = JSONObject().put("releaseCheck", "v1.3.5/native-splash-cap").put("stage", stage)
            .put("durationMs", SystemClock.uptimeMillis() - started)
        Thread({ runtime.logLine("Native Android start screen released by its cap releaseCheck=v1.3.5/native-splash-cap", context) }, "mindwtr-log").start()
    }


    fun attach() {
        attaches += 1
        if (attaches > 1) ProcessCoreHost.logHostReuse("activity-recreate", attaches, busy)
    }


    fun contentShown() {
        if (focus == null) refreshFocus()
        if (projects == null) refreshProjects()
        ProcessCoreHost.contentShown()
    }


    private fun currentRoute() = lastRouteOf(screen, menu.quickView, menu.screen, menu.historyTab, openProjectId,
        menu.own("savedSearch").optString("id").ifEmpty { null }, search != null, menu.sheet)
    private fun routeKey() = currentRoute()?.let { it.pathname + it.params }


    private fun keepRoutes() {
        if (routeReady) return
        routeReady = true
        keepLastRoute(force = true)
        viewModelScope.launch { snapshotFlow { routeKey() }.collect { keepLastRoute() } }
    }

    private fun keepLastRoute(force: Boolean = false) {
        if (!routeReady) return
        val route = currentRoute() ?: return
        val key = route.pathname + route.params
        if (!force && key == keptRoute) return
        keptRoute = key
        val runtime = host ?: return
        val ageMs = routeAgeMs

        if (routeWrites.isShutdown) return
        runCatching {
            routeWrites.execute {
                runCatching { runtime.sessionRestoreWrite(route.pathname, route.params.toString(), ageMs) }
                    .onFailure { Log.w(CoreHost.TAG, "Last screen not stored ${failureForLog(it)}") }
            }
        }
    }


    fun firstContentReady(): Boolean = !loading && host != null && when {
        menu.screen != null -> !menu.firstPagePending
        screen == Screen.Focus -> focus != null
        screen == Screen.Projects -> if (menu.quickView == "projects") projects != null else !menu.firstPagePending
        else -> !menu.firstPagePending
    }


    fun show(target: Screen) {
        val switched = target != screen
        if (switched) { keepProjectReturn(null); closeRowChecklists() }
        screen = target
        saved["screen"] = target.name
        if (switched) focused(target)
    }

    fun leftScreen() {
        storeProcessing()
        waitingDrafts.openedSafely()
    }

    fun storeProcessing() {
        main.removeCallbacks(storeTypedStep)
        runCatching { processing?.let { processingStore.write(it.state()) } }.onFailure { Log.w(CoreHost.TAG, "Process Inbox not kept ${failureForLog(it)}") }
    }


    fun restart() {
        storeProcessing()
        waitingDrafts.hold(waitingDrafts.drafts + WaitingDrafts.open { saved.get<Any>(it) })
        Workspace.restart(getApplication())
    }


    private fun isOpen(draft: String) = when (draft) {
        "editorKey" -> editor != null
        "capturing" -> capture != null
        "captureModal" -> captureModal.open != null
        else -> processing != null
    }


    private fun holdDrafts(drafts: Map<String, Any>) {
        waitingDrafts.hold(drafts)
        if ("editorKey" in drafts) keepKey(null)
    }


    private fun setAsideDrafts(stored: Map<String, Any>) {
        stored.forEach { (draft, value) ->
            saved.remove<Any>(draft)
            WaitingDrafts.setAside(when (draft) {
                "editorKey" -> drafts.file(value as String)
                "capturing" -> captureStore.file
                "captureModal" -> captureModal.file
                else -> processingStore.file
            }, unopenedDrafts)
        }
        if ("editorKey" in stored) keepKey(null)
        Log.w(CoreHost.TAG, "Stored drafts not opened again drafts=${stored.keys.joinToString(",")}")
    }


    private class ReadDrafts(val editor: Result<RestoredEditor>?, val flow: Result<InboxProcessing?>?, val editorDraft: JSONObject?, val flowDraft: InboxProcessing?,
        val flowTask: JSONObject?) {
        val flowEnded = flow != null && flow.exceptionOrNull()?.let { cannotResumeInbox(it.message) } == true
        val keptEditorText: String? = editorDraft?.takeIf { hasUnsavedEdits(it) && editor?.exceptionOrNull()?.let(::taskIsGone) == true }?.let(::typedText)?.ifEmpty { null }
            ?: editorDraft?.takeIf { editor?.getOrNull()?.asksFirst == true }?.let(::typedText)
        val keptFlowText: String? = flowDraft?.takeIf { stored -> when {
            flowEnded -> stored.holdsText && (flowTask == null || !stored.alreadySaved(flowTask))
            else -> flow?.getOrNull() != null && flowTask != null && stored.overwritesNewer(flowTask)
        } }?.typedText(flowTask)
        val asks get() = listOfNotNull(keptEditorText, keptFlowText).size
        val unread get() = listOfNotNull(
            "editorKey".takeIf { editor?.exceptionOrNull()?.let { !taskIsGone(it) } == true },
            "processing".takeIf { flow?.exceptionOrNull()?.let { !cannotResumeInbox(it.message) } == true })
    }


    private fun readDrafts(runtime: CoreHost, stored: JSONObject?, flow: InboxProcessing?) = ReadDrafts(
        stored?.let { draft ->
            runCatching { TaskEditor.restore(readEditor(runtime, draft.getString("id")), draft).let { restored -> restored.copy(editor = withView(runtime, restored.editor)) } }
                .onFailure { failure -> Log.w(CoreHost.TAG, "Editor draft not restored ${failureForLog(failure)}") }
        },
        flow?.let {
            if (!it.canResume) return@let Result.failure(IllegalStateException("INVALID_INPUT: Stored by an older version"))
            runCatching { InboxProcessing.started(runtime.startInboxProcessing(processingMode, it.resume().toString()))?.resumedFrom(it, freshStart) }
                .onFailure { failure -> Log.w(CoreHost.TAG, "Process Inbox not resumed ${failureForLog(failure)}") }
        }, stored, flow, flow?.let { runCatching { runtime.taskEditorModel(it.taskId).getJSONObject("draft") }.getOrNull() })


    private fun showDrafts(read: ReadDrafts): Map<String, Any> {
        val unread = WaitingDrafts.open { draft -> if (draft !in read.unread) null else if (draft == "editorKey") editorKey else true }
        if (read.keptEditorText != null) askAboutEditor(read.keptEditorText, read.editor?.getOrNull())
        else read.editor?.onSuccess(::reopenEditor)?.onFailure { if (taskIsGone(it)) { keepEditor(null); showToast(null, t("task.linkNotFound"), "warning") } }
        if (read.keptFlowText != null) askAboutProcessing(read.keptFlowText, read.flow?.getOrNull())
        else if (read.flow != null && "processing" !in unread) {
            val ended = read.flow.exceptionOrNull()?.message.orEmpty()
            if (ended.startsWith("INVALID_INPUT")) setAsideDrafts(mapOf("processing" to true))
            keepProcessing(read.flow.getOrNull())
            if (ended.startsWith("STALE_REVISION")) showToast(null, userMessage(checkNotNull(read.flow.exceptionOrNull())), "warning")
        }
        return unread
    }


    internal var keptDrafts by mutableStateOf(emptyList<KeptDraft>()); private set

    private fun reopenEditor(restored: RestoredEditor) {
        resumeEditor(restored)
        if (restored.changesDropped) showToast(null, t("taskEdit.checklistChangesDropped"))
    }

    private fun askAboutEditor(text: String, restored: RestoredEditor?) {
        val key = editorKey ?: return
        keepKey(null)
        keptDrafts = keptDrafts + KeptDraft(if (restored == null) "task.linkNotFound" else "process.keptTextChanged", text,
            use = restored?.takeUnless { it.editor.readOnly }?.let { { keepKey(key); reopenEditor(it) } },
            settle = {
                drafts.delete(key)
                restored?.editor?.takeIf { discardSettles(true, restored.owedSave != null, it.attachments != null, it.readOnly) }?.let(::settleAttachments)
            })
    }

    private fun askAboutProcessing(text: String, resumed: InboxProcessing?, settled: () -> Unit = {}) {
        saved.remove<Any>("processing")
        keptDrafts = keptDrafts + KeptDraft(if (resumed == null) "process.itemLeftInbox" else "process.keptTextChanged", text,
            use = resumed?.let { { keepProcessing(it.returned()) } },
            settle = {
                processingStore.delete()
                resumed?.let(::endProcessing)
                settled()
            })
    }

    internal fun useKeptDraft(kept: KeptDraft) {
        keptDrafts = keptDrafts - kept
        kept.use?.invoke()
    }

    internal fun settleKeptDraft(kept: KeptDraft) {
        keptDrafts = keptDrafts - kept
        kept.settle()
    }

    internal fun copyKeptDraft(kept: KeptDraft) {
        if (copyText(getApplication(), kept.text)) settleKeptDraft(kept)
        else showToast(null, t("list.taskCopyFailed"), "error")
    }


    private fun openWaitingDrafts() {
        val waiting = waitingDrafts.drafts
        if (waiting.isEmpty()) return
        val key = waiting["editorKey"] as? String
        var read: ReadDrafts? = null
        performThen({ read?.let { showWaitingDrafts(waiting, key, it) } }) { runtime ->
            read = readDrafts(runtime, key?.let(drafts::read), processingStore.read()?.returned().takeIf { "processing" in waiting })
        }
    }

    private fun showWaitingDrafts(waiting: Map<String, Any>, key: String?, read: ReadDrafts) {
        key?.let(::keepKey)
        var unread = showDrafts(read)
        if (unread.isNotEmpty() && !Workspace.hostStopped) {
            val failure = (if ("editorKey" in unread) read.editor else read.flow)?.exceptionOrNull()
            showToast(null, failure?.let(::userMessage) ?: userMessage(""), "warning")
            if (key != null && "editorKey" in unread) setAsideDrafts(mapOf("editorKey" to key))
            unread = unread - "editorKey"
        }
        if ("capturing" in waiting) captureStore.read()?.let(::resumeCapture)
        if ("captureModal" in waiting) captureModal.resume()
        holdDrafts(unread)
        pumpEdits()
    }


    internal fun keptForRestart(failure: Throwable): Boolean {
        if (!Workspace.hostStopped) return false
        error = failure.message ?: failure.javaClass.simpleName
        return true
    }


    private fun keepKey(key: String?) {
        editorKey = key
        saved["editorKey"] = key
    }


    private fun keepEditor(value: TaskEditor?) {
        editor = value
        if (value == null) {
            editorKey?.let(drafts::delete)
            keepKey(null)
            pendingSave = null
            return
        }
        val key = editorKey ?: UUID.randomUUID().toString().also(::keepKey)
        val state = value.state(paneSettle.chosen(value.session))
        pendingSave?.let {
            state.put("pending", JSONObject().put("base", JSONObject(it.base)).put("patch", JSONObject(it.patch)).put("checklist", it.title).put("requestId", it.requestId)
                .put("attachments", it.attachments))
        }
        drafts.write(key, state, value.model.takeIf { value.dirty || value.pending.isNotEmpty() })
    }


    private fun resumeEditor(draft: RestoredEditor) {
        val restored = draft.editor
        val pending = draft.owedSave
        keepEditor(restored)
        if (pending != null) paneSettle.choose(restored.session, draft.chosen)
        if (restored.previewCompletionSeq != null && pending == null) saveQueued = true
        if (pending == null || failedAction != null) return
        fun map(name: String) = pending.getJSONObject(name).let { m -> m.keys().asSequence().associateWith<String, String?> { m.getString(it) } }
        val action = FailedAction("saveDraft", restored.id, pending.optString("checklist"), base = map("base"), patch = map("patch"),
            requestId = pending.optString("requestId"), attachments = pending.optString("attachments"))
        failedAction = action
        pendingSave = action
        keepEditor(restored)
        sendDraft(action)
    }

    private fun restore(pending: ProcessCoreHost.PendingFailure, storedProcessing: InboxProcessing?, storedCapture: CaptureDraft?) {
        val action = pending.action

        if (action.kind in CAPTURE_KINDS) storedCapture?.let { keepCapture(it.copy(pending = action)) }
        if (action.kind in CAPTURE_MODAL_KINDS) captureModal.restored(action)

        if (action.kind == "saveSearch") keepSearch(SearchState(action.title, saveName = action.patch["name"], saveRequestId = action.id, submitted = action.patch["name"]))
        if (action.kind in STEP_KINDS) storedProcessing?.let { keepProcessing(it.copy(pending = action)) }
        if (action.kind == "createProject") setProjectDraft(action.title, action.base["areaId"], action.id)
        areaFilter = pending.areas
        if (action.kind == "saveDraft") pendingSave = action
        pending.editor?.let { open ->
            keepEditor(open)
            paneSettle.choose(open.session, pending.chosen)
        }

        pending.menuPage?.let(menu::restorePage)
        focus = pending.focus
        focusRevision = pending.focus?.revision.orEmpty()
        projects = pending.projects
        keepProject(pending.project?.projectId)
        project = pending.project
        show(pending.screen)
        failedAction = action
        error = pending.error
        writable = true
        loading = false
        if (slowStart) host?.let { logSlowStart(it, "boot") }
    }


    fun completeAction(id: String, taskRevision: String) = FailedAction("complete", id, patch = mapOf("taskRevision" to taskRevision))


    fun complete(id: String, taskRevision: String, askNext: Boolean = false) {
        val action = completeAction(id, taskRevision)
        perform(action) { runtime ->
            val reply = runtime.completeTask(id, taskRevision)
            acknowledged(action)
            val toast = reply.optJSONObject("toast")
            val undo = reply.optJSONObject("undo")
            if (toast != null && undo != null) {
                ui { showToast(null, toast.getString("message"), "info", toast.getString("undoLabel"), 5200) { undoCompletion(undo.put("id", id)) } }
                if (askNext) askNextAction(runtime, id)
            }
        }
    }


    internal fun askNextAction(runtime: CoreHost, taskId: String) {

        val prompt = runCatching { runtime.menuRead("projectNextActionPrompt", JSONObject().put("taskId", taskId).toString()).optJSONObject("prompt") }
            .onFailure { Log.w(CoreHost.TAG, "Project next action prompt not read ${failureForLog(it)}") }.getOrNull()
        if (prompt != null) ui { nextAction.show(prompt) }
    }


    fun undoInboxDecision(receipt: JSONObject) {
        val action = FailedAction("inboxDecisionUndo", receipt.getString("taskId"), patch = mapOf("receipt" to receipt.toString()))
        perform(action) { runtime ->
            runtime.undoInboxDecision(receipt.toString())
            acknowledged(action)
        }
    }


    fun undoCompletion(undo: JSONObject) {
        val action = FailedAction("completeUndo", undo.getString("id"), patch = mapOf("undo" to undo.toString()))
        perform(action) { runtime ->
            runtime.undoTaskCompletion(undo.toString())
            acknowledged(action)
        }
    }


    internal fun acknowledged(action: FailedAction) {
        ProcessCoreHost.clearFailure(action)
        ui { failedAction = null }
    }


    internal fun owe(action: FailedAction) { failedAction = action }


    private fun addRows(runtime: CoreHost, id: String, model: JSONObject) {
        val hydrated = runtime.editTaskDraft(id, model.getJSONObject("draft").toString(), "")
        model.put("displayValues", hydrated.optJSONObject("displayValues"))
        model.put("priorityChoices", hydrated.optJSONArray("priorityChoices"))
        hydrated.getJSONObject("layout").optJSONArray("mainFields")?.let { model.getJSONObject("layout").put("mainFields", it) }
    }

    private fun readEditor(runtime: CoreHost, id: String): EditorModel {
        val model = runtime.taskEditorModel(id)
        val view = runtime.taskView(JSONObject().put("id", id).toString())
        val field = if (view.getBoolean("readOnly")) null
            else runtime.editTaskChecklist(id, model.getJSONObject("draft").toString(), view.getJSONArray("checklistBase").toString(), "").getJSONObject("field")
        field?.let { addRows(runtime, id, model) }
        return EditorModel.of(model, view, field)
    }


    fun openEditor(id: String, routeTab: String? = null) {
        if ("editorKey" in waitingDrafts) return openWaitingDrafts()
        if (editor?.id != id) paneSettle.request(SettleGoal.Keep) { readAndOpen(id, routeTab) }
    }

    private fun readAndOpen(id: String, routeTab: String?) {
        val moreOpen = routeTab == "task" || (routeTab == null && menu.screen == null && screen == Screen.Inbox && search == null)
            || prefs.getString(TASK_MORE_FIELDS_KEY, null) == "true"
        perform { runtime ->
            val opened = readEditor(runtime, id)
            ui {
                if (editor?.let { !it.readOnly && (it.dirty || editsPending) } == true) return@ui menu.whenIdle { openEditor(id, routeTab) }
                if (editor != null) closeEditor()
                suggestions = emptyMap(); taskView = null; taskViewDepth = VIEW_WINDOW; checklistAddFocus = false; keepEditor(TaskEditor.open(opened, moreOpen))
            }
        }
    }


    fun toggleMoreFields() {
        val current = editor ?: return
        val open = !current.moreOpen
        keepEditor(current.withMoreFields(open))
        prefs.edit().putString(TASK_MORE_FIELDS_KEY, open.toString()).apply()
    }


    internal fun openSavedTask(taskId: String, projectId: String?): Unit = menu.whenIdle { leaveTask {
        closeSearch()
        menu.closeSheet()
        if (projectId != null) openFromSearch(Screen.Projects, projectId) else { menu.toTabs(); show(Screen.Focus); highlight(taskId) }
        menu.whenIdle { openEditor(taskId, "task") }
    } }


    private fun withView(runtime: CoreHost, current: TaskEditor): TaskEditor {
        val sent = current.fullDraft()
        return current.viewed(stepEditor(runtime, current, sent, "").view, sent)
    }


    private fun stepEditor(engine: CoreHost, current: TaskEditor, sent: Map<String, String>, edit: String): Stepped {
        val queued = checklistEditOf(edit)

        val listEdit = queued?.let { currentChecklistEdit(it, current.checklistNow) }
        val checked = listEdit?.let { engine.editTaskChecklist(current.id, draftJson(sent), current.checklistNow, it.toString()) }
        val list = checked?.getJSONArray("checklist")?.toString() ?: current.checklistNow

        val model = engine.editTaskDraft(current.id, checked?.getJSONObject("draft")?.toString() ?: draftJson(sent), if (queued == null) edit else "", list)
        val field = if (current.readOnly) null else engine.editTaskChecklist(current.id, model.getJSONObject("draft").toString(), list, "").getJSONObject("field")
        return Stepped(current.model.edited(model, field), checked?.let { list }, checked?.menuText("focusId"))
    }


    val editsPending get() = editor?.pending?.isNotEmpty() == true

    var editorPickerOpen by mutableStateOf(false)


    private val editorCovered get() = editorPickerOpen || attachments.link != null || attachments.view != null || attachments.capturingPhoto
        || ai.working == "editor" || ai.answer != null || editorMenu.promoteTitle != null

    val editorClean get() = editor?.closesOnNavigation(editsPending, covered = editorCovered) ?: true

    val editorHoldsEntries get() = !editorClean && (!taskBeside || editorCovered || editor?.waitingFor != null || editor?.previewCompletionSeq != null
        || paneSettle.wasRefused(editor?.session))

    private var inFlight: Pair<String, Long>? = null

    private var editRefusal: String? = null


    fun editDraft(edit: JSONObject, field: String? = null) {
        val current = editor ?: return
        if (current.previewCompletionSeq != null) return
        keepEditor(current.queued(edit.toString(), field))
        pumpEdits()
    }


    fun relativeStart(amount: Any?, unit: String?) {
        val current = editor ?: return
        val latest = current.pending.map { JSONObject(it.edit) }.lastOrNull { it.optString("type") == "relativeStart" }
        val shown = current.view.fields.relativeStart ?: return
        editDraft(JSONObject().put("type", "relativeStart")
            .put("amount", amount ?: latest?.get("amount") ?: shown.getInt("amount"))
            .put("unit", unit ?: latest?.getString("unit") ?: shown.getString("unit")), if (amount != null) RELATIVE_AMOUNT else null)
    }

    fun pumpEdits() {
        val current = editor
        val runtime = host
        if (inFlight != null || current == null || runtime == null || busy || failedAction != null) return
        val next = current.pending.firstOrNull() ?: run {
            if (saveQueued && !current.waiting) { saveQueued = false; saveEditor() }
            return
        }
        val ticket = current.session to next.seq
        inFlight = ticket
        val sent = current.fullDraft()
        background(listOf(Part.Editor), { engine -> runCatching { stepEditor(engine, current, sent, next.edit) } }) { reply, _ ->
            if (inFlight == ticket) inFlight = null


            val now = editor?.takeIf { it.session == ticket.first && it.pending.firstOrNull()?.seq == ticket.second }
                ?: return@background pumpEdits()
            reply.onSuccess { step ->

                keepEditor(now.viewed(step.view, sent).copy(pending = now.pending.drop(1)).withChecklist(step.checklist ?: now.checklist))
                step.focusId?.let { checklistFocus = it }
                if (error != null && error == editRefusal) error = null
                editRefusal = null
            }.onFailure { failure ->
                if (keptForRestart(failure)) return@background


                Log.w(CoreHost.TAG, "Editor edit refused", failure)
                keepEditor(now.refused(now.pending.first()))
                editRefusal = failure.message ?: failure.javaClass.simpleName
                error = editRefusal
                saveQueued = false
                paneSettle.refused(now.session)
            }
            pumpEdits()
            if (!editsPending && saveQueued && editor?.waiting == false) { saveQueued = false; saveEditor() }
        }
    }


    fun settleTypedRows() {
        val current = editor?.takeIf { editRefusal == null } ?: return
        val settled = current.typedRowsSettled()
        if (settled === current) return
        keepEditor(settled)
        pumpEdits()
    }


    fun editChecklist(edit: JSONObject, field: String? = null) = editDraft(JSONObject().put("checklist", edit), field)


    fun checklistFocused() { checklistFocus = null }


    var checklistAddFocus by mutableStateOf(false); private set

    fun revealChecklist() { if (editor != null) checklistAddFocus = true }

    fun checklistAddFocused() { checklistAddFocus = false }


    fun typeChecklistAdd(text: String) { editor?.takeIf { it.previewCompletionSeq == null && it.checklistAdd != text }?.let { keepEditor(it.copy(checklistAdd = text)) } }


    fun submitChecklistAdd() {
        val current = editor ?: return
        val queued = current.checklistAddQueued()
        if (queued === current) return
        keepEditor(queued)
        pumpEdits()
    }


    fun readTaskView(more: Boolean = false) {
        val current = editor ?: return
        if (more) taskViewDepth += VIEW_WINDOW
        val depth = taskViewDepth
        val input = JSONObject().put("id", current.id)
        if (!current.readOnly) input.put("draft", JSONObject(draftJson(current.fullDraft()))).put("checklist", JSONArray(current.checklistNow))

        if (!current.readOnly && current.attachments != null) input.put("attachments", JSONArray(current.attachmentsNow))
        background(listOf(Part.TaskView), { runtime -> readView(runtime, input, depth) }) { view, mine ->
            if (fresh(mine, Part.TaskView) && editor?.id == current.id) { taskView = view; taskViewNote = current.text("description") }
        }
    }


    private fun readView(runtime: CoreHost, input: JSONObject, depth: Int): JSONObject {
        val first = runtime.taskView(JSONObject(input.toString()).put("offset", 0).put("limit", VIEW_WINDOW).toString())
        val checklist = { view: JSONObject -> view.menuObjects("rows").firstOrNull { it.getString("type") == "checklist" } }
        val items = checklist(first)?.getJSONArray("items") ?: return first
        try {
            while (items.length() < minOf(depth, checklist(first)!!.getInt("total"))) {
                val next = checklist(runtime.taskView(JSONObject(input.toString()).put("offset", items.length()).put("limit", VIEW_WINDOW)
                    .put("revision", first.getString("revision")).toString()))?.getJSONArray("items")
                if (next == null || next.length() == 0) break
                for (index in 0 until next.length()) items.put(next.get(index))
            }
        } catch (failure: Exception) {
            if (failure.message?.startsWith("STALE_REVISION") != true) throw failure
        }
        return first
    }


    fun resetChecklist() {
        val current = editor ?: return

        val revision = taskView?.takeIf { it.getString("id") == current.id }?.optString("taskRevision") ?: return
        sendReset(FailedAction("resetChecklist", current.id, UUID.randomUUID().toString(), patch = mapOf("taskRevision" to revision)))
    }

    private fun sendReset(action: FailedAction) = perform(action) { runtime ->
        try {
            runtime.resetTaskChecklist(action.id, action.title, action.patch["taskRevision"].orEmpty())
        } catch (failure: Exception) {

            if (failure.message?.startsWith("STALE_REVISION") == true) ui { menu.whenIdle { readTaskView() } }
            throw failure
        }
        acknowledged(action)
        val fresh = readEditor(runtime, action.id)
        ui {
            editor?.takeIf { it.id == action.id }?.let { keepEditor(it.reloaded(fresh, keepChecklist = true)) }
            editChecklist(JSONObject().put("kind", "uncheckAll"))
        }
    }


    fun editFields(values: Map<String, Any?>) {
        if ("projectId" in values || "areaId" in values) ai.destinationEdited()
        editDraft(JSONObject().put("type", "fields").put("patch", JSONObject().apply { values.forEach { (field, value) -> put(field, value ?: JSONObject.NULL) } }))
    }

    internal fun applyAIEdit(edit: JSONObject) {
        val current = editor ?: return
        if (current.previewCompletionSeq != null) return
        val patch = edit.optJSONObject("patch")
        val typed = buildMap { for (field in TYPED_FIELDS) if (patch?.has(field) == true) put(field, patch.getString(field)) }
        keepEditor(current.copy(inputs = current.inputs + typed, resolved = current.resolved + typed))
        editDraft(edit)
    }


    internal fun whenEdited(session: String, then: (TaskEditor) -> Unit) {
        val current = editor?.takeIf { it.session == session } ?: return
        if (failedAction != null) return
        if (editsPending || current.waiting) main.postDelayed({ whenEdited(session, then) }, 100)
        else if (current.checklistAdd.isBlank()) then(current)
    }

    internal fun addAISteps(checklist: String, edit: JSONObject?) {
        val current = editor ?: return
        if (current.previewCompletionSeq != null) return
        if (editsPending) { main.postDelayed({ addAISteps(checklist, edit) }, 100); return }
        keepEditor(current.withChecklist(checklist).queued(edit?.toString() ?: "", null))
        pumpEdits()
    }


    internal fun setDraftAttachments(taskId: String, next: String) {
        editor?.takeIf { it.id == taskId && it.previewCompletionSeq == null }?.let { keepEditor(it.withAttachments(next)) }
    }


    fun editText(field: String, text: String) { editor?.takeIf { it.previewCompletionSeq == null }?.let { keepEditor(it.edit(mapOf(field to text))) } }


    fun editInput(field: String, text: String) {
        val current = editor ?: return
        if (current.previewCompletionSeq != null) return
        keepEditor(current.typed(field, text))
        suggest(field, text)
    }


    fun suggest(field: String, text: String) {
        val id = editor?.id ?: return

        val coreField = if (field == WAITING_PROMPT) "assignedTo" else field
        background(listOf(Part.Editor), { runtime -> EditorSuggestions.parse(text, runtime.editorSuggestions(id, coreField, text, SUGGESTIONS)) }) { found, _ ->
            val current = editor?.takeIf { it.id == id } ?: return@background
            suggestions = suggestions + (field to found)
            if (field !in TYPED_FIELDS) return@background
            val resolved = current.resolve(field, text, found.draftValue)
            keepEditor(resolved)
            if (saveQueued && !resolved.waiting && !editsPending) { saveQueued = false; saveEditor() }
        }
    }


    fun closeEditor(settle: Boolean = true) {
        if (settle && editor?.previewCompletionSeq != null) return
        val closed = editor
        completedAt.closeEditorPicker()

        editor?.takeIf { discardSettles(settle, pendingSave != null, it.attachments != null, it.readOnly) }?.let(::settleAttachments)
        attachments.closed()
        editorMenu.closed()
        ai.cancelEditor()
        inFlight = null
        editRefusal = null
        taskView = null
        checklistFocus = null
        keepEditor(null)
        suggestions = emptyMap()
        saveQueued = false
        if (failedAction == null) error = null
        conflict = false
        paneSettle.closed()

        if (processing?.takeIf { it.onScreen }?.taskId == closed?.id) editStep(JSONObject().put("reload", true))
    }


    private fun settleAttachments(closing: TaskEditor) {
        val from = closing.attachmentsFrom ?: closing.model.attachmentsBase
        attachments.settle(closing.id, closing.model.taskRevision, from, closing.attachmentsNow, from)
    }


    fun openWaitingPrompt() { editor?.let { keepEditor(it.copy(waitingFor = it.input("assignedTo"))); suggest(WAITING_PROMPT, it.input("assignedTo")) } }

    fun editWaitingPrompt(text: String) {
        editor?.let { keepEditor(it.copy(waitingFor = text)) }
        suggest(WAITING_PROMPT, text)
    }

    fun closeWaitingPrompt() { editor?.let { keepEditor(it.copy(waitingFor = null)) } }


    fun confirmWaiting() {
        val current = editor ?: return
        val person = current.waitingFor.orEmpty()
        keepEditor(current.assignWaiting(person))
        editFields(mapOf("status" to "waiting", "assignedTo" to person))
    }


    fun saveDraftAction(current: TaskEditor) =
        withRequestId(FailedAction("saveDraft", current.id, current.checklistSave, base = current.base, patch = current.patch,
            attachments = current.attachmentsSave), failedAction)


    fun completeEditor(backdated: JSONObject? = null) {
        val current = editor ?: return
        if (!writable || busy || failedAction != null || pendingSave != null || current.readOnly || current.previewCompletionSeq != null
            || current.checklistStructurePending || ai.working == "editor") return
        val view = taskView?.takeIf { it.optString("id") == current.id } ?: return
        if (view.menuObjects("rows").none { it.optString("type") == "status" && it.menuText("completeLabel") != null }) return
        if (backdated == null) return editorMenu.completeAfterSave(current)
        val queued = current.previewCompletionQueued(backdated)
        if (queued === current) return
        keepEditor(queued)
        saveQueued = true
        pumpEdits()
    }

    fun saveEditor() {

        if (editor?.checklistAdd?.isNotBlank() == true) submitChecklistAdd()
        val current = editor ?: return
        if (current.waiting || editsPending) { saveQueued = true; return }
        if (current.patch.isEmpty() && !current.checklistChanged && !current.attachmentsChanged) {
            return taskSettled(current.session, current.takeIf(::staysAfterSave), current.model) { closeEditor() }
        }
        if (busy) { saveQueued = true; return }
        if (failedAction != null && failedAction != saveDraftAction(current)) return paneSettle.refused(current.session)
        val action = saveDraftAction(current)
        if (isAnotherSave(pendingSave, action)) paneSettle.choose(current.session, null)
        pendingSave = action
        keepEditor(current)
        sendDraft(action)
    }


    private fun taskSettled(session: String?, kept: TaskEditor?, fresh: EditorModel?, closeTask: () -> Unit) {
        val steps = paneSettle.saved(session)
        if (kept == null || fresh == null) closeTask()
        else {
            host?.savedRevision = SavedRevision(kept.id, kept.model.taskRevision, fresh.taskRevision)
            if (fresh !== kept.model) renewEditor(kept, fresh)
        }
        steps?.run()
    }

    private fun staysAfterSave(open: TaskEditor): Boolean = paneSettle.keeps(open.session,
        unasked = taskBeside && open.previewCompletionSeq == null)

    fun saveAndLeave() = if (taskBeside) leaveTask {} else saveEditor()

    fun saveEditorThenOpening(link: JSONObject) {
        editor?.let { paneSettle.choose(it.session, UserStep.Link(link.toString())) }
        saveEditor()
    }

    fun saveEditorThen(action: SavedAction) {
        editor?.let { paneSettle.choose(it.session, UserStep.Menu(action)) }
        saveEditor()
    }

    fun followTaskTarget(target: JSONObject) {
        closeEditor()
        when (target.getString("kind")) {
            "project" -> openFromSearch(Screen.Projects, target.getString("id"))
            "task" -> openEditor(target.getString("id"), "view")
            else -> { closeSearch(); menu.openContexts(target.getString("value")) }
        }
    }

    private fun sendDraft(action: FailedAction) {
        val owner = editor?.takeIf { it.id == action.id }
        val previewCompletion = owner?.previewCompletionSeq != null
        perform(action) { runtime ->
            try {
                runtime.saveTaskDraft(action.id, draftJson(action.base), draftJson(action.patch), action.title, action.attachments, action.requestId)
            } catch (failure: Exception) {
                val tryAgain = !refusedUnwritten(action.kind, failure.message.orEmpty())
                if (!tryAgain) ui {
                    pendingSave = null; failedAction = null
                    editor?.let { keepEditor(it.copy(previewCompletionSeq = null)) }
                }
                ui { paneSettle.refused(owner?.session, tryAgain) }
                throw failure
            }
            acknowledged(action)
            val fresh = if (owner != null && staysAfterSave(owner)) runCatching { readEditor(runtime, action.id) }.getOrNull() else null
            if (action.attachments.isNotEmpty()) attachments.settleSaved(runtime, action.id, JSONObject(action.attachments))
            if (previewCompletion) {
                if (action.patch["completedAt"] != null) {
                    Log.i(CoreHost.TAG, "Preview task saved with selected completion time releaseCheck=v1.3.10/preview-backdated-completion platform=android outcome=saved")
                } else {
                    Log.i(CoreHost.TAG, "Native Android Preview task completion saved releaseCheck=v1.3.9/preview-mark-done platform=android outcome=saved")
                }
            }
            ui {
                val kept = editor?.takeIf { fresh != null && it.session == owner?.session && staysAfterSave(it) }
                if (kept != null || !previewCompletion || editor?.session == owner?.session) taskSettled(owner?.session, kept, fresh) { closeEditor(settle = false) }
            }
        }
    }

    internal fun taskRevision(runtime: CoreHost, taskId: String): String =
        runtime.taskView(JSONObject().put("id", taskId).put("offset", 0).put("limit", 1).toString()).getString("taskRevision")

    private fun renewSavedRevision(then: () -> Unit) {
        val saved = host?.savedRevision
        if (saved == null || failedAction != null) return then()
        var read: Result<EditorModel>? = null
        val reading = tryPerform(finished = {
            editor?.takeIf { it.id == saved.taskId && !it.dirty && !editsPending }?.let { open -> read?.let { showReread(open, it) } }
            then()
        }) { runtime ->
            read = runCatching { readEditor(runtime, saved.taskId) }.onSuccess { runtime.savedRevision = saved.copy(after = it.taskRevision) }
        }
        if (!reading) then()
    }

    private fun showReread(open: TaskEditor, read: Result<EditorModel>) {
        read.onSuccess { if (it.taskRevision != open.model.taskRevision || it.readOnly != open.readOnly) renewEditor(open, it) }
            .onFailure { if (taskIsGone(it)) closeEditor() }
    }

    private fun renewEditor(current: TaskEditor, fresh: EditorModel) {
        inFlight = null
        editRefusal = null
        saveQueued = false
        pendingSave = null
        keepEditor(current.renewed(fresh))
        if (taskView != null) menu.whenIdle { readTaskView() }
    }

    private val rereadWhenUncovered = Runnable { rereadTaskBeside() }

    private fun rereadTaskBeside() {
        rereadOwed = editor != null && !taskBeside
        val open = editor?.takeIf { taskBeside && !it.dirty && !editsPending } ?: return
        if (busy) return menu.whenIdle(::rereadTaskBeside)
        if (!editorClean) {
            main.removeCallbacks(rereadWhenUncovered)
            main.postDelayed(rereadWhenUncovered, REREAD_COVERED_MS)
            return
        }
        background(emptyList(), { runtime -> runCatching { readEditor(runtime, open.id) } }) { reply, mine ->
            val current = editor?.takeIf { it.session == open.session && !it.dirty && !editsPending } ?: return@background
            if (busy || mine <= commandAt || !editorClean) return@background rereadTaskBeside()
            showReread(current, reply)
        }
    }

    internal fun showUndoneDates(taskId: String) = menu.whenIdle { if (editor?.id == taskId && !editsPending) reloadEditor() }

    fun reloadEditor() {
        val id = editor?.id ?: return
        perform { runtime ->
            val fresh = readEditor(runtime, id)
            val current = editor ?: return@perform
            val reloaded = withView(runtime, current.reloaded(fresh))
            ui { keepEditor(reloaded) }
        }
    }


    fun refresh() {
        val at = depth()
        val mine = ++issued
        perform { runtime ->
            val lists = read(runtime, at)

            ui { showLists(lists, mine); menu.retryRead() }
        }
    }


    fun refreshFocus() {

        if (focus == null && busy) return menu.whenIdle(::refreshFocus)
        val depth = focus.depth()
        val controls = menu.focusControls.state.toString()
        background(listOf(Part.Focus), { runtime -> readFocus(runtime, null, depth, controls) }) { view, mine -> if (fresh(mine, Part.Focus)) showFocus(view) }
    }


    fun loadMoreFocus(key: String) {
        val view = focus?.copy(revision = focusRevision) ?: return
        val depth = view.depth() + (key to (view.section(key)?.rows?.size ?: 0) + PAGE)
        val mine = ++issued
        perform { runtime ->
            val next = readFocus(runtime, view, depth, view.state.toString())
            ui { if (fresh(mine, Part.Focus)) showFocus(next) }
        }
    }


    internal fun editFocusControls(edit: JSONObject) {
        val depth = focus.depth()
        val controls = menu.focusControls.state.toString()
        val mine = ++issued
        perform { runtime ->
            val next = readFocus(runtime, null, depth, controls, edit.toString())
            ui { if (fresh(mine, Part.Focus)) showFocus(next) }
        }
    }


    private fun showFocus(view: FocusView?) {
        focusRevision = view?.revision.orEmpty()

        if (view != null && focus?.sameShown(view) == true) return
        focus = view
        view?.let(menu.focusControls::adopt)

        pomodoro.refresh()
    }


    internal fun focusRevision(): String = focusRevision

    private fun FocusView?.depth(): Map<String, Int> = this?.sections?.associate { it.key to it.rows.size }.orEmpty()

    private fun depth() = Depth(focus.depth(), openProjectId, maxOf(PAGE, project?.items?.size ?: 0), menu.focusControls.state.toString())


    fun toggle(group: String) {
        val view = projectsView
        projectsView = if (group == "deferred") view.copy(showDeferred = !view.showDeferred) else view.copy(showArchived = !view.showArchived)
        projectsView.save(prefs)
    }


    var newArea by mutableStateOf<JSONObject?>(null); private set

    var newAreaDraft by mutableStateOf(NewAreaDraft()); private set

    private var newAreaAssignment: NewAreaAssignment? = null

    fun openNewArea(projectId: String) {
        areaMove = null
        newArea = JSONObject()
        newAreaDraft = NewAreaDraft(projectId = projectId)
        readNewArea()
    }


    var projectMenu by mutableStateOf<String?>(null); private set
    fun openProjectMenu(projectId: String?) { projectMenu = projectId }

    var areaMove by mutableStateOf<Pair<String, JSONObject>?>(null); private set
    fun openAreaMove(projectId: String) {
        projectMenu = null
        background(emptyList(), { runtime -> runtime.menuRead("projectAreaOptions", JSONObject().put("projectId", projectId).toString()) }) { options, _ ->
            areaMove = projectId to options
        }
    }
    fun closeAreaMove() { areaMove = null }
    fun moveToArea(area: JSONObject?) {
        val (projectId, _) = areaMove ?: return
        areaMove = null
        projectDetails.moveToArea(projectId, area)
    }
    fun closeNewArea() { newArea = null; newAreaDraft = NewAreaDraft() }
    fun pickNewAreaColor(color: String) { newAreaDraft = newAreaDraft.copy(color = color) }

    fun editNewAreaName(name: String) {
        newAreaDraft = newAreaDraft.copy(name = name, check = null)
        val target = newArea?.optJSONObject("newArea") ?: return
        background(emptyList(), { runtime -> runtime.menuRead("manageCheck", JSONObject().put("target", target).put("name", name).toString()) }) { check, _ ->
            if (newAreaDraft.name == name) newAreaDraft = newAreaDraft.copy(check = check)
        }
    }

    fun addArea() {
        val draft = newAreaDraft
        val name = draft.name.trim()
        if (!draft.canSave) return
        val sheet = newArea ?: return
        val color = draft.color ?: sheet.optJSONArray("colors")?.optString(0) ?: return
        val requestId = UUID.randomUUID().toString()
        newAreaAssignment = draft.projectId?.let { NewAreaAssignment(it, requestId, name) }
        menu.settings.createArea(sheet.getJSONObject("newArea"), name, color, requestId)
        closeNewArea()
    }

    internal fun areaCreated(requestId: String) {
        val assignment = newAreaAssignment?.takeIf { it.requestId == requestId } ?: return
        newAreaAssignment = null
        menu.whenIdle {
            background(emptyList(), { runtime -> runtime.menuRead("projectAreaOptions", JSONObject().put("projectId", assignment.projectId).toString()) }) { options, _ ->
                assignment.area(options)?.let { projectDetails.moveToArea(assignment.projectId, it) }
            }
        }
    }

    fun readNewArea() {
        if (newArea == null) return
        background(emptyList(), { runtime -> runtime.menuRead("projectAreaManager", "{}") }) { reply, _ -> if (newArea != null) newArea = reply }
    }


    private fun readProjects(runtime: CoreHost): ProjectsView {
        val view = ProjectsView.parse(runtime.projects(projectTagFilter))
        val ids = expandedProjects
        return if (ids.isEmpty()) view
        else view.withOpenTasks(runtime.menuRead("projectOpenTasks", JSONObject().put("projectIds", JSONArray(ids.toList())).toString()))
    }


    fun toggleProjectTasks(projectId: String) {
        expandedProjects = if (projectId in expandedProjects) expandedProjects - projectId else expandedProjects + projectId
        if (projectId in expandedProjects) refreshProjects()
    }


    fun toggleAllProjectTasks() {
        val ids = projects?.expandableIds.orEmpty()
        expandedProjects = if (ids.isNotEmpty() && expandedProjects.containsAll(ids)) emptySet() else ids
        if (expandedProjects.isNotEmpty()) refreshProjects()
    }


    fun toggleArea(bucket: String, areaId: String) {
        projectsView = projectsView.toggledArea(bucket, areaId)
        projectsView.save(prefs)
    }


    fun toggleFocusSection(key: String, shown: Map<String, Boolean>) {
        focusView = focusView.toggledSection(key, shown)
        focusView.save(prefs)
    }


    private fun focusFolds() = GroupCollapse.all(prefs, "focus-next", 200).apply {
        GroupCollapse.axis(prefs, "focus-schedule", "schedule", 200).let { later -> for (index in 0 until later.length()) put(later.getString(index)) }
    }


    fun toggleFocusGroup(heading: JSONObject) {
        val axis = heading.getString("axis")
        GroupCollapse.toggle(prefs, if (axis == "schedule") "focus-schedule" else "focus-next", axis, heading.getString("id"))
        refreshFocus()
    }


    fun setFocusDetails(on: Boolean) {
        focusView = focusView.withDetails(on)
        focusView.save(prefs)
    }


    fun toggleFocusOnly() {
        focusView = focusView.toggledFocusOnly()
        focusView.save(prefs)
    }

    fun showAreaSheet(open: Boolean) { areaSheet = open }

    fun showStatusMenu(task: TaskRow?) {
        statusMenu = task
        checklistMoveEligible = null
        if (task != null && task.status == "inbox") readChecklistTargets(task.id, "", eligibleOnly = true) { reply -> if (statusMenu?.id == task.id) checklistMoveEligible = task.id.takeIf { reply.getBoolean("eligible") } }
    }

    var checklistMoveEligible by mutableStateOf<String?>(null); private set
    var checklistTargetsFor by mutableStateOf<TaskRow?>(null); private set
    var checklistTargets by mutableStateOf<JSONObject?>(null); private set
    var checklistTargetQuery by mutableStateOf(""); private set

    fun openChecklistTargets(task: TaskRow) {
        statusMenu = null
        checklistTargetsFor = task
        checklistTargetQuery = ""
        checklistTargets = null
        readChecklistTargets(task.id, "") { reply -> if (checklistTargetsFor?.id == task.id && checklistTargetQuery.isEmpty()) checklistTargets = reply }
    }

    fun searchChecklistTargets(text: String) {
        val task = checklistTargetsFor ?: return
        checklistTargetQuery = text
        readChecklistTargets(task.id, text) { reply -> if (checklistTargetsFor?.id == task.id && checklistTargetQuery == text) checklistTargets = reply }
    }

    fun closeChecklistTargets() {
        checklistTargetsFor = null
        checklistTargets = null
    }

    fun moveToChecklist(targetId: String) {
        val task = checklistTargetsFor ?: return
        closeChecklistTargets()
        menu.command("taskChecklistMove", JSONObject().put("sourceId", task.id).put("targetId", targetId))
    }

    internal fun checklistMoved(sourceId: String, targetId: String, toast: JSONObject) {
        showToast(null, toast.getString("message"), "info", toast.getString("undoLabel"), 5_200) {
            menu.whenIdle { menu.command("taskChecklistMoveUndo", JSONObject().put("sourceId", sourceId).put("targetId", targetId)) }
        }
    }

    private fun readChecklistTargets(sourceId: String, query: String, eligibleOnly: Boolean = false, apply: (JSONObject) -> Unit) {
        val input = JSONObject().put("sourceId", sourceId).put("query", query).apply { if (eligibleOnly) put("eligibleOnly", true) }
        background(listOf(Part.MenuDialog), { runtime -> runtime.menuRead("checklistTargets", input.toString()) }) { reply, _ -> apply(reply) }
    }


    var pullSync by mutableStateOf("idle"); private set
    private var pullRunning = false
    private var pullShown = 0


    fun pullToSync() {
        val runtime = host ?: return
        if (pullRunning) return
        pullRunning = true
        pullSync = "syncing"
        val mine = ++pullShown
        Thread({
            val outcome = runCatching { runtime.pullSync() }.getOrElse { failure ->
                Log.w(CoreHost.TAG, "Pull to sync failed ${failureForLog(failure)}")
                pullSyncFailure(t("settings.lastSyncError"), failure, ::userMessage)
            }
            ui {
                pullRunning = false
                val indicator = outcome.optString("indicator", "error")
                pullSync = if (indicator == "idle") "idle" else indicator
                if (indicator != "idle") main.postDelayed({ if (mine == pullShown && !pullRunning) pullSync = "idle" }, 900)
                outcome.optJSONObject("toast")?.let { showToast(it) }
            }
        }, "mindwtr-pull-sync").start()
    }


    fun openDestination(task: TaskRow) {
        statusMenu = null
        destinationFor = task
        destinationQuery = ""
        destinationPicker = null
        readDestination()
    }


    fun searchDestination(text: String) {
        destinationQuery = text
        readDestination()
    }

    fun closeDestination() {
        destinationFor = null
        destinationPicker = null
    }

    private fun readDestination() {
        val task = destinationFor ?: return
        val query = destinationQuery
        background(listOf(Part.MenuDialog), { runtime -> runtime.menuRead("taskDestination", JSONObject().put("id", task.id).put("query", query).toString()) }) { reply, _ ->
            if (destinationFor?.id == task.id && destinationQuery == query) destinationPicker = reply
        }
    }


    fun openDates(task: TaskRow): Unit = settleOpenTask(task.id, SettleGoal.Keep) { readDates(task) }

    internal fun settleOpenTask(taskId: String, goal: SettleGoal, refused: () -> Unit = {}, then: () -> Unit): Unit =
        if (editor?.id == taskId) paneSettle.request(goal, refused, then) else then()

    private fun readDates(task: TaskRow) {
        datesFor = task.id
        datesSheet = null
        datesPicker = null
        readDates(JSONObject().put("taskId", task.id))
    }

    fun editDates(field: String, value: String) = datesSheet?.let { sheet ->
        readDates(datesInput(sheet).put("draft", JSONObject(sheet.getJSONObject("draft").toString()).put(field, value)))
    }

    fun pickDatesDay(field: String, day: String) = datesSheet?.let { sheet ->
        readDates(datesInput(sheet).put("pick", JSONObject().put("field", field).put("day", day)))
    }

    private fun datesInput(sheet: JSONObject) =
        JSONObject().put("taskId", sheet.getString("taskId")).put("base", sheet.getJSONObject("base")).put("draft", sheet.getJSONObject("draft"))

    private fun readDates(input: JSONObject) {
        val taskId = input.getString("taskId")
        background(listOf(Part.MenuDialog), { runtime -> runtime.menuRead("taskDates", input.toString()).getJSONObject("sheet") }) { sheet, _ ->
            if (datesFor == taskId) datesSheet = sheet
        }
    }

    fun closeDates() {
        datesFor = null
        datesSheet = null
        datesPicker = null
    }

    fun saveDates() {
        val sheet = datesSheet ?: return
        closeDates()
        if (sheet.getJSONObject("draft").toString() == sheet.getJSONObject("base").toString()) return
        menu.command("taskDatesSave", JSONObject().put("taskId", sheet.getString("taskId")).put("base", sheet.getJSONObject("base"))
            .put("draft", sheet.getJSONObject("draft")))
    }

    fun swipeFocus(task: TaskRow) = menu.command("taskSwipeFocus", JSONObject().put("taskId", task.id).put("taskRevision", task.taskRevision))

    val rowChecklistOpen = mutableStateMapOf<String, Boolean>()
    val rowChecklists = mutableStateMapOf<String, JSONObject>()
    val rowChecklistDrafts = mutableStateMapOf<String, String>()
    private var rowChecklistVersion by mutableIntStateOf(0)
    private val rowChecklistEdits = RowChecklistEdits(
        schedule = { key, delay, run -> main.postAtTime(run, key.intern(), android.os.SystemClock.uptimeMillis() + delay) },
        cancel = { key -> main.removeCallbacksAndMessages(key.intern()) },
        send = { taskId, payload -> menu.whenIdle { settleOpenTask(taskId, SettleGoal.Act, { rowChecklistSettled(taskId, RowChecklistOutcome.Dropped) }) {
            payload()?.let { menu.command("taskRowChecklistEdit", it) }
        } } },
        changed = { rowChecklistVersion += 1 },
    )

    fun toggleRowChecklist(taskId: String) {
        if (rowChecklistOpen.remove(taskId) == true) rowChecklistEdits.flush(taskId) else rowChecklistOpen[taskId] = true
    }

    fun closeRowChecklists() {
        if (rowChecklistOpen.isEmpty()) return
        rowChecklistOpen.keys.toList().forEach(rowChecklistEdits::flush)
        rowChecklistOpen.clear()
    }

    fun readRowChecklist(taskId: String) {
        if (busy) return menu.whenIdle { readRowChecklist(taskId) }
        background(emptyList(), { runtime -> runtime.menuRead("taskRowChecklist", JSONObject().put("taskId", taskId).toString()).getJSONObject("checklist") }) { read, _ ->
            if (failedAction == null && rowChecklistEdits.isOwed(taskId)) rowChecklistEdits.settled(taskId, RowChecklistOutcome.Dropped)
            if (rowChecklistOpen[taskId] == true) rowChecklists[taskId] = read
            showRefusedRowChecklistTitle(taskId, read)
        }
    }

    private fun showRefusedRowChecklistTitle(taskId: String, read: JSONObject) {
        if (!rowChecklistDrafts[taskId].isNullOrBlank()) return
        rowChecklistEdits.nextRefusedTitle(taskId, read.menuObjects("items").map { it.getString("id") }.toSet())?.let { rowChecklistDrafts[taskId] = it }
    }

    fun shownRowChecklistItems(taskId: String): List<RowChecklistItem> {
        rowChecklistVersion
        return rowChecklists[taskId]?.let { shownRowChecklist(it, rowChecklistEdits.shown(taskId)) }.orEmpty()
    }

    fun rowChecklistTappable(read: JSONObject): Boolean = writable && failedAction == null && !read.optBoolean("readOnly")

    fun tickRowChecklistItem(taskId: String, item: RowChecklistItem) = editRowChecklist(taskId) { it.tick(item) }

    fun typeRowChecklistDraft(taskId: String, text: String) {
        rowChecklistDrafts[taskId] = text
        if (text.isBlank()) rowChecklistEdits.cleared(taskId) { rowChecklists[taskId]?.let { showRefusedRowChecklistTitle(taskId, it) } }
    }

    fun rowChecklistProblem(taskId: String): String? {
        rowChecklistVersion
        return rowChecklistEdits.problem(taskId)
    }

    fun submitRowChecklistDraft(taskId: String): Boolean {
        val read = rowChecklists[taskId] ?: return false
        val title = rowChecklistDrafts[taskId].orEmpty().trim()
        if (title.isEmpty() || !rowChecklistTappable(read)) return false
        rowChecklistDrafts[taskId] = ""
        rowChecklistEdits.problemHandled(taskId)
        editRowChecklist(taskId) { it.added += UUID.randomUUID().toString() to title }
        showRefusedRowChecklistTitle(taskId, read)
        return true
    }

    private fun editRowChecklist(taskId: String, edit: (RowChecklistPending) -> Unit) {
        val read = rowChecklists[taskId] ?: return
        if (!rowChecklistTappable(read)) return
        rowChecklistEdits.edit(taskId, edit)
    }

    internal fun rowChecklistSettled(taskId: String, outcome: RowChecklistOutcome, reason: String? = null) {
        val written = rowChecklistEdits.settled(taskId, outcome, reason)
        if (outcome == RowChecklistOutcome.Dropped && rowChecklistOpen[taskId] == true) readRowChecklist(taskId)
        written ?: return
        rowChecklists[taskId]?.let { read ->
            rowChecklists[taskId] = JSONObject(read.toString()).put("items", JSONArray(shownRowChecklist(read, written).map { item ->
                JSONObject().put("id", item.id).put("title", item.title).put("completed", item.completed).put("inline", JSONArray(item.inline))
            }))
        }
    }

    fun moveToDestination(destination: JSONObject) {
        val task = destinationFor ?: return
        closeDestination()
        menu.command("taskDestinationMove", JSONObject().put("id", task.id).put("taskRevision", task.taskRevision).put("destination", destination))
    }

    private var toastShown = 0

    internal fun showToast(title: String?, message: String, tone: String = "warning", action: String? = null, durationMs: Long? = null,
                           onAction: () -> Unit = {}) {
        toast = Toast(title, message, tone, action, onAction)
        toastShown++
        val shown = durationMs ?: toastDurationMs(null, action)
        expireToast(if (action != null) actionTimeout(shown) else shown)
    }

    private fun expireToast(afterMs: Long) {
        val mine = toastShown
        main.postDelayed({ if (mine == toastShown && !toastStays(toast?.action, accessibility()?.isTouchExplorationEnabled == true)) toast = null }, afterMs)
    }

    private fun accessibility() = getApplication<Application>().getSystemService(android.view.accessibility.AccessibilityManager::class.java)

    private fun actionTimeout(shown: Long): Long {
        if (android.os.Build.VERSION.SDK_INT < 29) return shown
        val accessibility = accessibility() ?: return shown
        return maxOf(shown, accessibility.getRecommendedTimeoutMillis(shown.toInt(),
            android.view.accessibility.AccessibilityManager.FLAG_CONTENT_TEXT or android.view.accessibility.AccessibilityManager.FLAG_CONTENT_CONTROLS).toLong())
    }


    internal fun showToast(toast: JSONObject, action: String? = null, tone: String = toast.optString("tone", "warning"), onAction: () -> Unit = {}) =
        showToast(toast.text("title")?.ifEmpty { null }, toast.getString("message"), tone, action, toastDurationMs(toast, action), onAction)

    fun dismissToast() { toast = null }


    fun taskFocusAction(id: String, focused: Boolean, taskRevision: String) =
        FailedAction("taskFocus", id, patch = mapOf("focused" to "$focused", "taskRevision" to taskRevision))


    fun setTaskFocus(id: String, focused: Boolean, taskRevision: String) {
        val action = taskFocusAction(id, focused, taskRevision)
        perform(action) { runtime ->
            val reply = runtime.setTaskFocus(id, focused, taskRevision)
            acknowledged(action)
            val blocked = reply.optString("blocked")
            if (blocked.isNotEmpty()) ui { showToast(reply.getString("blockedTitle"), blocked) }
        }
    }

    fun projectFocusAction(id: String, focused: Boolean, projectRevision: String) =
        FailedAction("projectFocus", id, patch = mapOf("focused" to "$focused", "projectRevision" to projectRevision))


    fun setProjectFocus(id: String, focused: Boolean, projectRevision: String) {
        val action = projectFocusAction(id, focused, projectRevision)
        perform(action) { runtime ->
            runtime.setProjectFocus(id, focused, projectRevision)
            acknowledged(action)
        }
    }


    fun statusAction(task: TaskRow, status: String) =
        withRequestId(FailedAction("update", task.id, base = mapOf("status" to task.status), patch = mapOf("status" to status)), failedAction)


    fun chooseStatus(task: TaskRow, status: String) {
        if (status == "done" && task.status != "done") { statusMenu = null; complete(task.id, task.taskRevision, askNext = true) }
        else if (!menu.rowStatus(task, status)) changeStatus(task, status)
    }


    fun changeStatus(task: TaskRow, status: String) {
        statusMenu = null
        if (status == task.status) return
        sendUpdate(statusAction(task, status))
    }


    private fun sendUpdate(action: FailedAction) = perform(action) { runtime ->
        runtime.updateTask(action.id, json(action.base), json(action.patch), action.requestId)
        acknowledged(action)
    }


    fun retryOwed() {
        val action = failedAction ?: return
        when (action.kind) {
            "capture" -> sendCapture(action)
            "captureLines" -> sendLines(action)
            "capturePicker" -> sendPicker(action)
            "captureModal", "captureModalLines" -> captureModal.retry(action)
            "complete" -> complete(action.id, action.patch["taskRevision"].orEmpty())
            "completeUndo" -> undoCompletion(JSONObject(action.patch["undo"].orEmpty()))
            "inboxDecisionUndo" -> undoInboxDecision(JSONObject(action.patch["receipt"].orEmpty()))
            "update" -> sendUpdate(action)
            "saveDraft" -> sendDraft(action)
            "resetChecklist" -> sendReset(action)
            "taskFocus" -> setTaskFocus(action.id, action.patch["focused"] == "true", action.patch["taskRevision"].orEmpty())
            "projectFocus" -> setProjectFocus(action.id, action.patch["focused"] == "true", action.patch["projectRevision"].orEmpty())
            "createProject" -> createProject(action.base["areaId"].orEmpty())
            "areaFilter" -> sendAreaFilter(action)
            "saveSearch" -> sendSaveSearch(action)
            "inboxCommit", "inboxSkip" -> sendAnswer(action, reopen = processing?.hidden == false)


            "journal" -> perform(action) { runtime ->
                runtime.replayJournal().owed?.let { throw IllegalStateException(it) }
                acknowledged(action)

                if (!ProcessCoreHost.recovered(getApplication(), runtime)) throw IllegalStateException(ProcessCoreHost.failure?.error ?: "SAVE_FAILED")
            }


            "storage" -> ProcessCoreHost.failure?.action?.takeIf { it.kind == "journal" }?.let { owed -> failedAction = owed; retryOwed() }
                ?: perform(action) { runtime ->
                val lists = read(runtime, depth())
                acknowledged(action)
                ui { showLists(lists, ++issued) }
            }

            in ATTACHMENT_KINDS -> attachments.retry(action)

            in PROJECT_DETAIL_KINDS -> projectDetails.retry(action)
            in EDITOR_MENU_KINDS -> editorMenu.run(action)

            else -> menu.retry(action)
        }
    }


    private fun keepCapture(value: CaptureDraft?, persist: Boolean = true) {

        if (value == null && capture != null) voice.closed()
        capture = value
        saved["capturing"] = value != null
        if (value == null) captureStore.delete() else if (persist) captureStore.write(value.state())
    }


    fun openCapture(auto: AutoRecord = AutoRecord.OFF, projectId: String? = openProjectId, sectionId: String? = null) {
        if (capture != null) return
        if ("capturing" in waitingDrafts || "captureModal" in waitingDrafts) return openWaitingDrafts()
        val initialProps = projectId?.let { id -> JSONObject().put("projectId", id).apply { sectionId?.let { put("sectionId", it) } } }
        perform { runtime ->
            val view = runtime.openQuickCapture(initialProps)
            ui { openedCapture(view, "", auto) }
        }
    }


    fun openProjectCapture(projectId: String, sectionId: String? = null) {
        if (capture != null || captureModal.open != null) return
        if ("capturing" in waitingDrafts || "captureModal" in waitingDrafts) return openWaitingDrafts()
        val projectTask = JSONObject().put("projectId", projectId).put("sectionId", sectionId)
        perform { runtime ->
            val reply = runtime.menuRead("captureModalOpen", JSONObject().put("projectTask", projectTask).toString())
            ui { captureModal.opened(reply.getJSONObject("params"), reply) }
        }
    }


    internal fun openedCapture(view: JSONObject, text: String, auto: AutoRecord = AutoRecord.OFF) {
        captureInFlight = null
        keepCapture(CaptureDraft.opened(view).copy(text = text))
        voice.opened(auto)
        val addAnother = view.getJSONObject("addAnother")
        if (prefs.getString(ADD_ANOTHER_KEY, null) == "true" && !addAnother.getBoolean("value")) editCapture(addAnother.getJSONObject("edit"))
    }


    fun closeCapture() {
        keepCapture(null)
        captureInFlight = null
    }

    fun leftApp() { leaveApp = false }


    private fun resumeCapture(restored: CaptureDraft) {
        keepCapture(restored.reading())

        voice.opened(AutoRecord.OFF)
        val action = restored.pending ?: return
        if (failedAction != null) return
        failedAction = action
        when (action.kind) { "capture" -> sendCapture(action); "captureLines" -> sendLines(action); else -> sendPicker(action) }
    }


    fun typeCapture(text: String) {
        val current = capture ?: return
        keepCapture(current.copy(text = text).reading())
        pumpCapture()
    }


    fun editCapture(edit: JSONObject) {
        val current = capture ?: return

        keepCapture(current.copy(requests = current.requests + JSONObject().put("edit", edit)))
        pumpCapture()
    }


    fun setCaptureAddAnother(addAnother: JSONObject) {
        val on = addAnother.getJSONObject("edit").getBoolean("value")
        prefs.edit().apply { if (on) putString(ADD_ANOTHER_KEY, "true") else remove(ADD_ANOTHER_KEY) }.apply()
        editCapture(addAnother.getJSONObject("edit"))
    }

    fun setCaptureExpanded(open: Boolean) { capture?.let { keepCapture(it.copy(expanded = open)) } }


    fun openCapturePicker(kind: String) {
        val current = capture ?: return
        val picker = JSONObject().put("kind", kind).apply { if (kind != "priority") put("query", "") }
        keepCapture(current.copy(picker = picker, pickerRequestId = UUID.randomUUID().toString()).reading())
        pumpCapture()
    }

    fun closeCapturePicker() { capture?.let { keepCapture(it.copy(picker = null)) } }


    fun captureQuery(query: String) {
        val current = capture ?: return
        val picker = current.picker ?: return
        keepCapture(current.copy(picker = JSONObject(picker.toString()).put("query", query)).reading())
        pumpCapture()
    }


    fun pickCapture(edit: JSONObject, close: Boolean, clearQuery: Boolean = false) {
        val current = capture ?: return
        val picker = current.picker?.let { if (clearQuery && it.has("query")) JSONObject(it.toString()).put("query", "") else it }
        keepCapture(current.copy(picker = if (close) null else picker))
        editCapture(edit)
    }


    private var captureInFlight: JSONObject? = null


    fun pumpCapture() {
        val current = capture ?: return
        val runtime = host
        if (captureInFlight != null || runtime == null || busy || failedAction != null) return
        val next = current.requests.firstOrNull()
        if (next == null) {
            current.queuedSave?.let { saveCapture(openAfterSave = it == "edit") }
            return
        }
        captureInFlight = next
        val edit = next.optJSONObject("edit")
        val request = JSONObject().put("text", current.text).put("options", current.options)
            .apply { current.picker?.let { put("picker", it) }; edit?.let { put("edit", it) } }
        background(emptyList(), { engine -> runCatching { if (edit != null) engine.editQuickCapture(request.toString()) else engine.quickCaptureView(request.toString()) } }) { reply, _ ->
            if (captureInFlight === next) captureInFlight = null

            val now = capture?.takeIf { it.session == current.session && it.requests.firstOrNull() === next } ?: return@background pumpCapture()
            reply.onSuccess { result ->
                val view = if (edit != null) result.getJSONObject("view") else result
                if (edit != null) result.optJSONObject("notice")?.let { showToast(it) }
                val answered = now.copy(options = view.getJSONObject("options"), view = view, requests = now.requests.drop(1))

                keepCapture(answered.readingIfChangedSince(current))
            }.onFailure { failure ->
                if (keptForRestart(failure)) return@background

                Log.w(CoreHost.TAG, "Capture request refused", failure)
                showToast(null, userMessage(failure), "warning")
                keepCapture(now.refused())
            }
            pumpCapture()
        }
    }


    fun captureAction(current: CaptureDraft, openAfterSave: Boolean) = current.pending?.takeIf { it.kind == "capture" }
        ?: FailedAction("capture", current.captureId, current.text, patch = mapOf("options" to current.options.toString(), "openAfterSave" to "$openAfterSave"))


    fun saveCapture(openAfterSave: Boolean) {
        val current = capture ?: return

        if (voice.state.busy) return
        if (current.requests.isNotEmpty() || captureInFlight != null) {
            keepCapture(current.copy(queuedSave = if (openAfterSave) "edit" else "save"), persist = false)
            return
        }


        if (voice.state.held && !busy) {
            keepCapture(current.copy(queuedSave = null), persist = false)
            if (voice.saveHeld(current.text, current.options, openAfterSave)) return
        }
        val action = captureAction(current, openAfterSave)
        if (busy || (failedAction != null && failedAction != action)) return
        keepCapture(current.copy(pending = action, queuedSave = null))
        sendCapture(action)
    }


    private fun freeCapture(action: FailedAction) = ui {
        if (failedAction == action) failedAction = null
        capture?.let { keepCapture(it.copy(pending = null, captureId = UUID.randomUUID().toString(), pickerRequestId = UUID.randomUUID().toString(),
            snapshot = null, snapshotTaken = false)) }
    }


    private fun sendCapture(action: FailedAction) = perform(action) { runtime ->
        val request = JSONObject().put("text", action.title).put("options", JSONObject(action.patch["options"]!!)).put("captureId", action.id)
            .put("openAfterSave", action.patch["openAfterSave"] == "true")
        val reply = try {
            runtime.submitQuickCapture(request.toString())
        } catch (failure: Exception) {
            if (UPDATE_REFUSALS.any { failure.message?.startsWith(it) == true }) freeCapture(action)
            throw failure
        }
        acknowledged(action)
        ui { finishCapture(reply) }
    }


    private fun finishCapture(reply: JSONObject) {
        val current = capture ?: return
        val fresh = current.copy(pending = null, captureId = UUID.randomUUID().toString())
        when (reply.getString("kind")) {
            "saved" -> when (reply.getString("next")) {
                "open" -> {
                    keepCapture(null)
                    openSavedTask(reply.getString("taskId"), reply.menuText("projectId"))
                }
                "addAnother" -> {
                    val reset = reply.getJSONObject("reset")
                    keepCapture(fresh.copy(text = reset.getString("text"), options = reset.getJSONObject("options"), picker = null, confirm = null).reading())
                    pumpCapture()
                }
                else -> keepCapture(null)
            }
            "refused" -> {
                reply.getJSONObject("notice").let { showToast(it) }
                keepCapture(fresh)
            }
            else -> {
                val confirm = JSONObject(reply.getJSONObject("confirm").toString())
                keepCapture(fresh.copy(confirm = confirm, lineIds = List(reply.getInt("lineCount")) { UUID.randomUUID().toString() }))
            }
        }
    }

    fun cancelCaptureLines() { capture?.let { keepCapture(it.copy(confirm = null, lineIds = emptyList(), linesText = null)) } }


    fun createCaptureOneTask() {
        val current = capture ?: return
        if (current.lineIds.isEmpty() || current.pending != null || busy || failedAction != null) return
        val request = JSONObject().put("text", current.linesText ?: current.text).put("note", current.note()).toString()
        readThenPump(::performThen, ::ui, ::pumpCapture, { runtime -> runtime.menuRead("captureOneTask", request) }) { plan ->
            capture?.takeIf { it.session == current.session && it.lineIds.isNotEmpty() }?.let { keepCapture(it.asOneTask(plan)) }
        }
    }


    fun importCaptureText(uri: android.net.Uri) {
        if (capture == null) return
        readThenPump(::performThen, ::ui, ::pumpCapture, { runtime ->
            val text = getApplication<Application>().readPickedText(uri)
            runtime.menuRead("captureImport", JSONObject().put("text", text ?: JSONObject.NULL).toString())
        }) { plan ->
            capture?.let { current ->
                when (plan.getString("kind")) {
                    "confirmLines" -> keepCapture(current.copy(confirm = plan.getJSONObject("confirm"), linesText = plan.getString("text"),
                        lineIds = List(plan.getInt("lineCount")) { UUID.randomUUID().toString() }))
                    "setText" -> typeCapture(plan.getString("text"))
                    "refused" -> plan.getJSONObject("notice").let { showToast(it) }
                }
            }
        }
    }


    fun linesAction(current: CaptureDraft) = current.pending?.takeIf { it.kind == "captureLines" }
        ?: FailedAction("captureLines", current.lineIds.first(), current.linesText ?: current.text,
            patch = mapOf("options" to current.options.toString(), "captureIds" to current.lineIds.joinToString(",")))


    fun createCaptureLines() {
        val current = capture ?: return
        if (current.lineIds.isEmpty()) return
        val action = linesAction(current)
        if (busy || (failedAction != null && failedAction != action)) return
        keepCapture(current.copy(pending = action))
        sendLines(action)
    }


    private fun <T> onMain(work: () -> T): T {
        val done = java.util.concurrent.CountDownLatch(1)
        var result: Result<T>? = null
        main.post { result = runCatching(work); done.countDown() }
        done.await()
        return result!!.getOrThrow()
    }


    private fun sendLines(action: FailedAction) = perform(action) { runtime ->
        val ids = org.json.JSONArray(action.patch["captureIds"]!!.split(","))
        val submit = { name: String? ->
            runtime.submitQuickCaptureLines(JSONObject().put("text", action.title).put("options", JSONObject(action.patch["options"]!!))
                .put("captureIds", ids).put("snapshotFileName", name ?: JSONObject.NULL).toString())
        }
        val fresh = {
            val written = runtime.createQuickCaptureSnapshot(snapshots, menu.settings.transfer.operations::protectedNames)
            onMain { capture?.let { keepCapture(it.copy(snapshot = written, snapshotTaken = true)) } }
            submit(written)
        }
        val (taken, name) = onMain { (capture?.snapshotTaken == true) to capture?.snapshot }
        val reply = try {
            if (!taken) fresh() else try { submit(name) } catch (failure: Exception) {
                if (failure.message?.startsWith("STALE_REVISION") != true) throw failure
                fresh()
            }
        } catch (failure: Exception) {
            if (UPDATE_REFUSALS.any { failure.message?.startsWith(it) == true }) freeCapture(action)
            throw failure
        }
        acknowledged(action)
        ui {
            val current = capture ?: return@ui
            if (reply.getString("kind") == "saved") keepCapture(null) else {
                reply.getJSONObject("notice").let { showToast(it) }
                keepCapture(current.copy(pending = null, confirm = null, lineIds = emptyList(), linesText = null, snapshot = null, snapshotTaken = false))
            }
        }
    }


    fun pickerAction(current: CaptureDraft) = current.pending?.takeIf { it.kind == "capturePicker" }
        ?: FailedAction("capturePicker", current.pickerRequestId, current.picker?.optString("query").orEmpty().trim(),
            patch = mapOf("picker" to current.picker?.optString("kind").orEmpty(), "text" to current.text, "options" to current.options.toString()))


    fun submitCapturePicker() {
        val current = capture ?: return
        if (current.picker == null) return
        val action = pickerAction(current)
        if (action.title.isEmpty() || busy || (failedAction != null && failedAction != action)) return
        keepCapture(current.copy(pending = action))
        sendPicker(action)
    }


    private fun sendPicker(action: FailedAction) = perform(action) { runtime ->
        val request = JSONObject().put("picker", action.patch["picker"]).put("query", action.title).put("text", action.patch["text"])
            .put("options", JSONObject(action.patch["options"]!!)).put("requestId", action.id)
        val reply = try {
            runtime.submitQuickCapturePickerQuery(request.toString())
        } catch (failure: Exception) {
            if (UPDATE_REFUSALS.any { failure.message?.startsWith(it) == true }) freeCapture(action)
            throw failure
        }
        acknowledged(action)
        ui {
            capture?.let {
                keepCapture(it.copy(options = reply.getJSONObject("options"), picker = null, pending = null,
                    pickerRequestId = UUID.randomUUID().toString()).reading())
            }
            pumpCapture()
        }
    }


    private fun keepSearch(value: SearchState?) {
        search = value
        saved["search"] = value?.state()?.toString()
    }


    private var searchFocusNonce = 0

    fun openSearch(state: SearchState = SearchState()): Unit = leaveTask {
        keepSearch(state.reopened(++searchFocusNonce))
        searchView = null
        readSearch()
    }

    fun closeSearch(): Unit = leaveTask {
        keepSearch(null)
        searchView = null
    }

    private var searchTyped = 0


    fun editSearch(query: String) {
        val current = search ?: return
        keepSearch(current.copy(query = query))
        val mine = ++searchTyped
        main.postDelayed({ if (mine == searchTyped) readSearch() }, 200)
    }


    fun setSearchFilters(filters: JSONObject) {
        val current = search ?: return
        keepSearch(current.copy(filters = filters))
        readSearch()
    }

    fun keepSearchScroll(index: Int, offset: Int) { search?.let { keepSearch(it.copy(scrollIndex = index, scrollOffset = offset)) } }

    fun showSearchFilters(open: Boolean) { search?.let { keepSearch(it.copy(filtersOpen = open)) } }


    fun showSaveSearch(name: String?) { search?.let { keepSearch(it.copy(saveName = name)) } }


    private fun readSearch(done: (() -> Unit)? = null) {
        val request = search?.request() ?: return run { done?.invoke() }
        background(listOf(Part.Search), { runtime -> SearchView.parse(runtime.searchTasks(request)) }, done) { view, mine ->
            if (fresh(mine, Part.Search) && view.query == search?.query?.trim()) searchView = view
        }
    }

    fun saveSearchAction(current: SearchState, name: String) =
        FailedAction("saveSearch", current.saveRequestId, current.query.trim(), patch = mapOf("name" to name.trim()))


    fun saveSearch(name: String) {
        val current = search ?: return
        val action = saveSearchAction(current, name)
        if (busy || (failedAction != null && failedAction != action)) return
        keepSearch(current.copy(submitted = action.patch["name"]))
        sendSaveSearch(action)
    }

    private fun sendSaveSearch(action: FailedAction) = perform(action) { runtime ->
        try {
            runtime.saveSearch(JSONObject().put("query", action.title).put("name", action.patch["name"]).put("requestId", action.id).toString())
        } catch (failure: Exception) {

            if (UPDATE_REFUSALS.any { failure.message?.startsWith(it) == true }) ui { failedAction = null; search?.let { keepSearch(it.copy(submitted = null)) } }
            throw failure
        }
        acknowledged(action)
        ui { search?.let { keepSearch(it.copy(saveName = null, submitted = null, saveRequestId = UUID.randomUUID().toString())) } }
    }


    private fun listKey(project: String? = openProjectId) = listOf(menu.screen?.name, menu.list, screen.name, project).joinToString("|")


    fun isHighlighted(taskId: String) = taskId == highlightTaskId && highlightList == listKey()


    fun highlight(id: String, project: String? = null) {
        val where = listKey(project ?: openProjectId)
        highlightTaskId = id
        highlightList = where
        highlightJob?.cancel()
        highlightJob = viewModelScope.launch {
            withTimeoutOrNull(3_500) { snapshotFlow { listKey() }.dropWhile { it != where }.first { it != where } }
            highlightTaskId = null
            highlightList = null
        }
    }


    fun openFromSearch(target: Screen, projectId: String?): Unit = leaveTask {
        val below = search
        closeSearch()

        if (target == Screen.Projects) menu.openProjects(projectId, below)
        else {
            show(target)
            if (projectId != null) openProject(projectId)
        }
    }

    fun goTo(tab: Screen) {
        if (tab == Screen.Focus) menu.focusControls.openMainFocus()
        val here = tab == screen && menu.screen == null && search == null && processing?.onScreen != true
        if (here && (tab != Screen.Projects || openProjectId == null)) { menu.closeSheet(); return show(tab) }
        leaveScreens {
            closeSearch()
            menu.toTabs()
            if (here) closeProject()
            show(tab)
        }
    }

    private fun keepProcessing(value: InboxProcessing?, persist: Boolean = true) {
        processing = value
        saved["processing"] = value != null
        if (value == null) processingStore.delete() else if (persist) processingStore.write(value.state())
    }


    fun openProcessing(): Unit = leaveTask { startProcessing() }

    private fun startProcessing() {
        if (processing?.visiting == true) return returnToProcessing()
        if ("processing" in waitingDrafts) return openWaitingDrafts()
        perform { runtime ->
            val started = InboxProcessing.started(runtime.startInboxProcessing(processingMode))
            ui { keepProcessing(started) }
        }
    }


    private fun visitProject(projectId: String): Unit = leaveTask {
        val current = processing
        when {
            current == null || busy || failedAction != null -> {}
            current.edits.isNotEmpty() || stepInFlight != null -> keepProcessing(current.copy(queued = OPEN_PROJECT to projectId), persist = false)
            else -> {
                ai.cancelInbox()
                keepProcessing(current.visitsProject())
                menu.openProjects(projectId, inbox = true)
            }
        }
    }


    private fun returnToProcessing() {
        projectReturn?.takeIf { it.inbox }?.let { keepProjectReturn(it.copy(inbox = false)) }
        keepProcessing(processing?.takeIf { it.visiting }?.returned() ?: return)
        editStep(JSONObject().put("refresh", true))
    }


    private fun reopenAfterVisit(stopped: InboxProcessing) {
        keepProcessing(stopped)
        var read: ReadDrafts? = null
        menu.whenIdle { performThen({ read?.let(::showAfterVisit) }) { runtime -> read = readDrafts(runtime, null, stopped) } }
    }

    private fun showAfterVisit(read: ReadDrafts) {
        val resumed = read.flow?.getOrNull()
        when {
            "processing" in read.unread -> read.flow?.exceptionOrNull()?.let { showToast(null, userMessage(it), "warning") }
            read.keptFlowText != null -> {
                processing = null
                askAboutProcessing(read.keptFlowText, resumed, settled = ::startProcessing)
            }
            resumed != null -> keepProcessing(resumed)
            else -> {
                keepProcessing(null)
                showToast(null, t("process.itemLeftInbox"), "warning")
                startProcessing()
            }
        }
    }


    private fun resumeProcessing(restored: InboxProcessing) {
        val action = restored.pending
        if (action == null || failedAction != null) { keepProcessing(null); return }


        keepProcessing(restored.copy(hidden = true))
        failedAction = action
        sendAnswer(action, reopen = false)
    }


    fun switchProcessingMode(mode: String) {
        processingMode = mode
        prefs.edit().putString(PROCESSING_MODE_KEY, mode).apply()
        editStep(JSONObject().put("mode", mode))
    }


    fun rereadStep() {
        val current = processing?.takeIf { it.onScreen } ?: return
        if (failedAction != null) return
        keepProcessing(current.copy(edits = current.edits + JSONObject()), persist = false)
        pumpStep()
    }


    fun editStep(input: JSONObject) {
        val current = processing ?: return
        keepProcessing(current.copy(edits = current.edits.withEdit(input, stepInFlight), leaveRefused = false, discarding = false), persist = false)
        main.removeCallbacks(storeTypedStep)
        main.postDelayed(storeTypedStep, TYPING_PAUSE_MS)
        pumpStep()
    }


    private val storeTypedStep = Runnable { storeProcessing() }

    private var stepInFlight: JSONObject? = null


    fun pumpStep() {
        val current = processing ?: return
        val runtime = host
        if (stepInFlight != null || runtime == null || busy || failedAction != null) return
        val next = current.edits.firstOrNull()
        if (next == null) {
            current.queued?.let { (kind, choice) -> answer(kind, choice) }
            return
        }
        stepInFlight = next
        val request = JSONObject(next.toString()).put("sessionId", current.sessionId).put("taskId", current.taskId).put("step", current.step)
        background(emptyList(), { engine -> runCatching { engine.inboxProcessingStep(request.toString()) } }) { reply, _ ->
            if (stepInFlight === next) stepInFlight = null

            val now = processing?.takeIf { it.sessionId == current.sessionId && it.edits.firstOrNull() === next } ?: return@background pumpStep()
            reply.onSuccess { view -> keepProcessing(now.accepted(next, view), persist = false) }
                .onFailure { failure ->
                    if (keptForRestart(failure)) return@background


                    Log.w(CoreHost.TAG, "Process Inbox edit refused", failure)
                    if (next.length() == 0) {
                        keepProcessing(now.copy(edits = now.edits.drop(1)), persist = false)
                        return@background pumpStep()
                    }
                    if (next.optBoolean("refresh") && cannotResumeInbox(failure.message)) return@background reopenAfterVisit(now.copy(edits = now.edits.drop(1), queued = null))
                    val message = failure.message ?: failure.javaClass.simpleName
                    val shown = userMessage(failure)
                    showToast(null, shown, "warning")
                    val stale = message.startsWith("STALE_REVISION")
                    keepProcessing(if (stale) now.copy(edits = emptyList(), queued = null) else now.refused(next, shown), persist = false)
                    if (stale) openProcessing()
                }
            pumpStep()
        }
    }


    fun stepAction(current: InboxProcessing, kind: String, choice: String) = current.pending?.takeIf { it.kind == kind && it.title == choice }
        ?: FailedAction(kind, UUID.randomUUID().toString(), choice,
            patch = mapOf("sessionId" to current.sessionId, "taskId" to current.taskId, "step" to current.step))


    fun answer(kind: String, choice: String) {
        val current = processing ?: return
        if (current.edits.isNotEmpty() || stepInFlight != null) { keepProcessing(current.copy(queued = kind to choice), persist = false); return }
        if (kind == OPEN_PROJECT) {
            keepProcessing(current.copy(queued = null), persist = false)
            return visitProject(choice)
        }
        val leaving = choice == LEAVE_INBOX
        if (leaving && current.losesText && !current.discarding) return keepProcessing(current.copy(asking = true, queued = null), persist = false)
        current.refusal?.takeUnless { leaving && current.discarding }?.let { message ->
            keepProcessing(current.copy(queued = null), persist = false)
            return showToast(null, message, "warning")
        }
        if (leaving && !current.typed) return finishLeaving()
        val action = stepAction(current, kind, choice)
        if (busy || (failedAction != null && failedAction != action)) return
        keepProcessing(current.copy(pending = action, queued = null))
        sendAnswer(action)
    }


    private fun sendAnswer(action: FailedAction, reopen: Boolean = true) = perform(action) { runtime ->
        val request = JSONObject(action.patch).put("requestId", action.id)
        val reply = try {
            if (action.kind == "inboxSkip") runtime.skipInboxProcessingTask(request.apply { remove("step") }.toString())
            else runtime.commitInboxProcessingStep(request.put("decision", JSONObject().put("choice", action.title)).toString())
        } catch (failure: Exception) {
            val message = failure.message.orEmpty()
            if (!message.startsWith("STALE_REVISION")) {

                if (UPDATE_REFUSALS.any { message.startsWith(it) }) ui { failedAction = null; processing?.let { keepProcessing(if (it.hidden) null else it.copy(pending = null, leaveRefused = action.leavesInbox)) } }
                throw failure
            }
            val stays = reopen && action.leavesInbox
            val started = if (reopen && !stays) InboxProcessing.started(runtime.startInboxProcessing(processingMode)) else null
            acknowledged(action)
            ui { keepProcessing(if (stays) processing?.copy(pending = null, leaveRefused = true) else started); showToast(null, userMessage(failure), "warning") }
            return@perform
        }
        acknowledged(action)
        ui { finishAnswer(reply, action.leavesInbox) }
    }


    private fun finishAnswer(reply: JSONObject, leaving: Boolean) {
        reply.optJSONObject("notice")?.let { showToast(it) }

        reply.optJSONObject("toast")?.let { toast ->
            val receipt = toast.optJSONObject("undoReceipt")
            if (receipt == null) showToast(toast, tone = "info")
            else showToast(null, toast.getString("message"), "info", toast.getString("undoLabel"), 5200) { undoInboxDecision(receipt) }
        }

        val current = processing ?: return
        if (current.hidden) { keepProcessing(null); return }
        current.answered(leaving, reply)?.let { keepProcessing(it) } ?: if (leaving) finishLeaving() else closeProcessing()
    }


    private var afterLeaving: () -> Unit = {}

    fun leaveProcessing(then: () -> Unit = {}) {
        val current = processing?.takeIf { it.onScreen } ?: return then()
        if (busy) return menu.whenIdle { leaveProcessing(then) }
        afterLeaving = then
        if (current.asksToLeave(failedAction)) return keepProcessing(current.copy(asking = true), persist = false)
        ai.cancelInbox()
        answer("inboxSkip", LEAVE_INBOX)
    }

    fun stayInProcessing() { processing?.let { keepProcessing(it.copy(asking = false), persist = false) } }

    fun discardAndLeave() {
        val current = processing ?: return
        if (failedAction != null || !current.savesOnLeaving) return finishLeaving()
        keepProcessing(current.copy(asking = false, discarding = true), persist = false)
        answer("inboxSkip", LEAVE_INBOX)
    }

    internal fun copyAndLeave() {
        val current = processing ?: return
        if (copyText(getApplication(), current.typedText(null))) discardAndLeave()
        else showToast(null, t("list.taskCopyFailed"), "error")
    }

    private fun finishLeaving() {
        val then = afterLeaving
        afterLeaving = {}
        closeProcessing()
        menu.whenIdle(then)
    }


    private fun closeProcessing() {
        val current = processing ?: return
        ai.cancelInbox()
        keepProcessing(null)
        stepInFlight = null
        endProcessing(current)
    }

    private fun endProcessing(ended: InboxProcessing) =
        background(emptyList(), { runtime -> runCatching { runtime.endInboxProcessing(ended.sessionId) } }) { _, _ -> }

    private fun setProjectDraft(text: String, areaId: String?, requestId: String) {
        projectDraft = text
        projectAreaId = areaId
        projectRequestId = requestId
        saved["projectDraft"] = text
        saved["projectAreaId"] = areaId
        saved["projectRequestId"] = requestId
    }

    fun editProjectDraft(text: String) = setProjectDraft(text, projectAreaId, projectRequestId)


    fun chooseProjectArea(areaId: String) = setProjectDraft(projectDraft, areaId, projectRequestId)

    fun createProjectAction(areaId: String) = FailedAction("createProject", projectRequestId, projectDraft, base = mapOf("areaId" to areaId))


    fun createProject(areaId: String) {
        val action = createProjectAction(areaId)
        perform(action) { runtime ->
            runtime.createProject(action.title, areaId, action.id)
            acknowledged(action)
            ui { setProjectDraft("", null, UUID.randomUUID().toString()) }
        }
    }

    fun areaFilterAction(option: AreaOption) = FailedAction("areaFilter", option.next)


    fun setAreaFilter(option: AreaOption) = sendAreaFilter(areaFilterAction(option))


    private fun sendAreaFilter(action: FailedAction) = perform(action) { runtime ->
        runtime.setAreaFilter(action.id)
        acknowledged(action)
    }

    private fun keepProject(id: String?) {
        if (id != openProjectId) closeRowChecklists()
        openProjectId = id
        saved["project"] = id
    }


    internal fun followMarkdownLink(context: Context, target: JSONObject) {
        when (target.getString("kind")) {
            "external" -> openExternalLink(context, target.getString("href")) { outcome -> anyTime({ it.logLinkHandoff(outcome, "markdown") }, {}) }
            "askExternal" -> askExternalLink(context, target) { outcome -> anyTime({ it.logLinkQuestion(outcome, "markdown") }, {}) }
            "task" -> openEditor(target.getString("id"), "view")
            "project" -> openProject(target.getString("id"))
        }
    }

    fun openProject(id: String, notOpened: () -> Unit = {}): Unit = leaveTask {
        if (id != openProjectId) {
            projectCompletedCollapsed = true
            projectDetails.resetFilters()
        }
        val mine = ++issued
        val started = tryPerform(finished = { if (openProjectId != id) notOpened() }) { runtime ->
            debugProperty("open_project_delay_ms").toLongOrNull()?.let(Thread::sleep)
            val detail = readProject(runtime, id, null, PAGE)
            ui { if (fresh(mine, Part.Project)) { keepProject(id); project = detail } }
        }
        if (!started) notOpened()
    }

    fun keepProjectReturn(back: ProjectReturn?) {
        projectReturn = back
        saved["projectReturn"] = projectReturnText(back)
    }

    fun backFromProject(): Unit = leaveTask {
        val back = projectReturn
        closeProject()
        back?.let(menu::returnTo)
        back?.search?.let(::openSearch)
        if (back?.inbox == true) returnToProcessing()
    }

    fun closeProject() {
        keepProject(null)
        keepProjectReturn(null)
        menu.endBulk("project")
        project = null
        projectDetails.follow(null)
    }


    fun loadMoreProject() {
        val view = project ?: return
        val mine = ++issued
        perform { runtime ->
            val next = readProject(runtime, view.projectId, view, view.items.size + PAGE)
            ui { if (fresh(mine, Part.Project)) showProject(view.projectId, next) }
        }
    }


    fun toggleProjectTagFilter() {
        projectTagFilterOpen = !projectTagFilterOpen
        saved["projectTagFilterOpen"] = projectTagFilterOpen
    }


    fun chooseProjectTag(value: String) {
        projectTagFilter = value
        saved["projectTagFilter"] = value
        refreshProjects()
    }


    fun refreshProjects() {


        if (busy) return menu.whenIdle(::refreshProjects)
        val at = depth()
        background(listOf(Part.Projects, Part.Project), { runtime -> readProjects(runtime) to readOpen(runtime, at) }) { (list, detail), mine ->
            if (fresh(mine, Part.Projects)) projects = list
            if (fresh(mine, Part.Project)) showProject(at.project, detail)
        }
    }


    private fun refreshAll(synced: Boolean = false) {
        val at = depth()
        if (synced) {
            background(Part.entries, { runtime -> applySyncedChoices(runtime, prefs); read(runtime, at) }, apply = ::showLists)
            menu.refresh()
            if (search != null) readSearch()
            rereadTaskBeside()
            rereadStep()
            return
        }

        voice.refreshDefault()
        AfterCommandReads.run(AfterCommandReads.order(screen, menu.screen != null, search != null)) { step, done ->
            when (step) {
                AfterCommandReads.Read.Search -> readSearch(done)
                AfterCommandReads.Read.Menu -> menu.refresh(done)
                AfterCommandReads.Read.Focus -> background(listOf(Part.Focus, Part.Areas), { runtime -> read(runtime, at, Screen.Focus) }, done, ::showLists)
                AfterCommandReads.Read.Projects ->
                    background(listOf(Part.Projects, Part.Project, Part.Areas), { runtime -> read(runtime, at, Screen.Projects) }, done, ::showLists)
                AfterCommandReads.Read.AllLists -> background(Part.entries, { runtime -> read(runtime, at) }, done, ::showLists)
            }
        }
    }


    private fun readOpen(runtime: CoreHost, at: Depth): ProjectDetail? = at.project?.let { id ->
        try {
            readProject(runtime, id, null, at.projectItems)
        } catch (failure: Exception) {
            if (failure.message?.startsWith("TASK_NOT_FOUND") != true) throw failure
            null
        }
    }


    private fun showProject(id: String?, detail: ProjectDetail?) {
        if (id != openProjectId) return
        project = detail
        if (openProjectRemoved(id, detail != null)) leaveRemovedProject()
    }

    private fun leaveRemovedProject() {
        if (projectReturn?.inbox == true && menu.projectShown && editor == null) return backFromProject()
        keepProject(null)
        keepProjectReturn(null)
    }


    private fun projectWindow(runtime: CoreHost, id: String, offset: Int, revision: String, filterEdit: JSONObject? = null): JSONObject =
        runtime.menuRead("projectDetailFilterView", JSONObject().put("projectId", id).put("offset", offset).put("limit", PAGE)
            .apply { if (revision.isNotEmpty()) put("revision", revision) }
            .put("showCompleted", projectShowCompleted).put("completedCollapsed", projectCompletedCollapsed)
            .put("collapsedSectionIds", projectSectionFolds(prefs, id))
            .put("filters", projectDetails.listFilterState).put("filterSheetOpen", projectDetails.listFilterSheet != null)
            .apply { filterEdit?.let { put("filterEdit", it) } }.toString())


    fun editProjectFilters(edit: JSONObject) {
        val id = openProjectId ?: return
        menu.whenIdle {
            background(listOf(Part.Project), { runtime -> ProjectDetail.parse(projectWindow(runtime, id, 0, "", edit)) }) { detail, mine ->
                if (id != openProjectId || !fresh(mine, Part.Project)) return@background
                detail.listFilters?.getJSONObject("filters")?.getJSONObject("state")?.let(projectDetails::keepFilters)
                project = detail
            }
        }
    }


    fun showProjectCompleted(on: Boolean) {
        projectShowCompleted = on
        prefs.edit().putString(PROJECT_SHOW_COMPLETED_KEY, on.toString()).apply()
        refreshProjects()
    }


    fun toggleProjectCompleted() {
        projectCompletedCollapsed = !projectCompletedCollapsed
        refreshProjects()
    }

    fun toggleProjectSection(sectionId: String) {
        toggleProjectSectionFold(prefs, openProjectId ?: return, sectionId)
        refreshProjects()
    }


    private fun readProject(runtime: CoreHost, id: String, start: ProjectDetail?, depth: Int): ProjectDetail {
        var view = start ?: ProjectDetail.parse(projectWindow(runtime, id, 0, ""))
        while (view.items.size < minOf(depth, view.total)) {
            val next = try {
                view.append(projectWindow(runtime, id, view.items.size, view.revision))
            } catch (failure: Exception) {
                if (failure.message?.startsWith("STALE_REVISION") != true) throw failure
                return if (start == null) view else readProject(runtime, id, null, depth)
            }
            if (next.items.size == view.items.size) break
            view = next
        }
        return view
    }


    private fun readFocus(runtime: CoreHost, start: FocusView?, depth: Map<String, Int>, controls: String, edit: String = ""): FocusView {
        val folds = focusFolds().toString()
        var view = start ?: FocusView.parse(runtime.focus(PAGE, controls, edit, folds))
        val state = view.state.toString()
        for ((key, want) in depth) {
            while (true) {
                val loaded = view.section(key) ?: break
                if (loaded.rows.size >= minOf(want, loaded.rowTotal)) break
                val next = try {
                    view.append(runtime.focusWindow(key, loaded.rows.size, PAGE, view.revision, state, folds))
                } catch (failure: Exception) {
                    if (failure.message?.startsWith("STALE_REVISION") != true) throw failure

                    return if (start == null) view else readFocus(runtime, null, depth, state)
                }
                if (next.section(key)?.rows?.size == loaded.rows.size) break
                view = next
            }
        }
        return view
    }


    private fun read(runtime: CoreHost, at: Depth, shown: Screen? = null) = Lists(
        if (shown == null || shown == Screen.Focus) readFocus(runtime, null, at.focus, at.controls) else null,
        if (shown == null || shown == Screen.Projects) readProjects(runtime) else null,
        at.project,
        if (shown == null || shown == Screen.Projects) readOpen(runtime, at) else null,
        AreaFilter.parse(runtime.areaFilter()),
    )


    private fun showLists(lists: Lists, mine: Long) {
        lists.focus?.let { if (fresh(mine, Part.Focus)) { showFocus(it); readSucceeded() } }

        lists.projects?.let { read ->
            if (fresh(mine, Part.Projects)) projects = read
            if (fresh(mine, Part.Project)) showProject(lists.projectId, lists.project)
        }
        if (fresh(mine, Part.Areas)) areaFilter = lists.areas
    }


    internal fun readSucceeded() {
        if (failedAction == null) error = null
    }

    internal fun ui(update: () -> Unit) { main.post(update) }


    private var issued = 0L
    private var commandAt = 0L
    private val shownAt = HashMap<Part, Long>()


    internal enum class Part { Focus, Projects, Project, ProjectDetails, Areas, Editor, TaskView, Search, Menu, More, MenuDialog, Pomodoro }


    internal fun issue(): Long = ++issued


    internal fun fresh(mine: Long, part: Part) = (mine > commandAt && mine > (shownAt[part] ?: 0L)).also { if (it) shownAt[part] = mine }


    internal fun anyTime(work: (CoreHost) -> Unit, failed: (Throwable) -> Unit) {
        val runtime = host ?: return
        Thread({
            runCatching { work(runtime) }.onFailure { failure ->
                Log.e(CoreHost.TAG, "Core action failed action=anyTime ${failureForLog(failure)}")
                ui { failed(failure) }
            }
        }, "mindwtr-any-time").start()
    }


    internal fun <T> background(parts: List<Part>, read: (CoreHost) -> T, always: (() -> Unit)? = null, apply: (T, Long) -> Unit) {
        val runtime = host

        if (runtime == null || busy || failedAction != null) return run { always?.invoke() }
        val mine = ++issued
        Thread({
            val result = runCatching { read(runtime) }
            result.exceptionOrNull()?.let { Log.e(CoreHost.TAG, "Core action failed action=background ${failureForLog(it)}") }
            ui {
                try { show(parts, mine, result, apply) } finally { always?.invoke() }
            }
        }, "mindwtr-read").start()
    }


    private fun <T> show(parts: List<Part>, mine: Long, result: Result<T>, apply: (T, Long) -> Unit) {

        if (result.isFailure && parts.map { fresh(mine, it) }.none { it }) return
        result.onSuccess { apply(it, mine) }.onFailure { failure ->

            if (busy || failedAction != null) return@onFailure
            val message = failure.message ?: failure.javaClass.simpleName
            error = message
            if (message.startsWith("SAVE_FAILED")) {
                val failed = FailedAction("storage", "")
                Log.w(CoreHost.TAG, "Core background read failed lock=storage")
                ProcessCoreHost.recordFailure(ProcessCoreHost.PendingFailure(failed, message, menu.page, editor, paneSettle.chosen(editor?.session), screen, focus, projects, project, areaFilter))
                failedAction = failed
            }
        }
    }


    internal fun perform(action: FailedAction? = null, work: (CoreHost) -> Unit) {
        tryPerform(action, work = work)
    }


    internal fun performThen(finished: () -> Unit, work: (CoreHost) -> Unit) { tryPerform(finished = finished, work = work) }


    internal fun tryPerform(action: FailedAction? = null, finished: (() -> Unit)? = null, work: (CoreHost) -> Unit): Boolean {
        val runtime = host
        val waited = paneSettle.running


        if (failedAction == null) ProcessCoreHost.failure?.takeIf { it.action.kind == "journal" }?.let { owed ->
            failedAction = owed.action
            error = owed.error
        }
        if (busy || runtime == null || (failedAction != null && failedAction != action)) {
            if (waited) showToast(null, t("settings.feedback.actionFailed"))
            return false
        }
        val open = editor
        if (action != null && failedAction == null && open != null && (open.dirty || editsPending) && action.touches(open.id, open.text("projectId"))) {
            paneSettle.request(SettleGoal.Act, { finished?.invoke() }) { if (!tryPerform(action, finished, work)) finished?.invoke() }
            return true
        }
        busy = true
        if (action != null) commandAt = ++issued
        if (failedAction == null) error = null
        conflict = false
        Thread({
            var done = false


            var stale = false
            try {

                debugProperty("delay_action_ms").toLongOrNull()?.let(Thread::sleep)
                work(runtime); done = true
            }
            catch (failure: Throwable) {
                val message = failure.message ?: failure.javaClass.simpleName
                val refused = refusedUnwritten(action?.kind, message)
                stale = action != null && action.kind !in STALE_SHOWN && message.startsWith("STALE_REVISION")
                val failed = if ((action != null && !refused) || message.startsWith("SAVE_FAILED")) {
                    action ?: FailedAction("storage", "")
                } else null
                Log.e(CoreHost.TAG, "Core action failed action=${action?.kind ?: "read"} lock=${failed?.kind ?: "none"} ${failureForLog(failure)}")

                if (failed != null) {
                    ProcessCoreHost.recordFailure(ProcessCoreHost.PendingFailure(failed, message, menu.page, editor, paneSettle.chosen(editor?.session), screen, focus, projects, project, areaFilter))
                }
                val dropped = waited && failed == null
                if (dropped) ui { showToast(null, if (taskIsGone(failure)) t("task.linkNotFound") else userMessage(failure)) }
                if (stale) acknowledged(action!!)
                else if (!dropped) ui {

                    val owed = failedAction?.takeIf { action == null && it.kind != "storage" }
                    if (owed == null) {
                        error = message
                        conflict = message.startsWith("STALE_REVISION")
                        if (failed != null) failedAction = failed
                    }
                }
            } finally {
                ui {
                    busy = false
                    if ((done || stale) && action != null) {
                        refreshAll()
                        if (action.kind !in EDITOR_OWNED_KINDS) rereadTaskBeside()
                    }
                    finished?.invoke()
                    if (action != null && failedAction == null) openWaitingDrafts()
                }
            }
        }, "mindwtr-action").start()
        return true
    }
}


data class NewAreaDraft(val name: String = "", val color: String? = null, val check: JSONObject? = null, val projectId: String? = null) {

    val canSave get() = name.isNotBlank() && check?.optBoolean("saveDisabled") == false
}


data class NewAreaAssignment(val projectId: String, val requestId: String, val name: String) {

    fun area(options: JSONObject): JSONObject? = options.menuObjects("areas").let { areas ->
        areas.firstOrNull { it.getString("id") == requestId.lowercase() }
            ?: areas.firstOrNull { it.getString("label").trim().equals(name, ignoreCase = true) }
    }
}
