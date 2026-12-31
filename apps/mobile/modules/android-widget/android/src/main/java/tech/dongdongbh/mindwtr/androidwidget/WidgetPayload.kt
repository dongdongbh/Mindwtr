package tech.dongdongbh.mindwtr.androidwidget

import android.content.Context
import android.content.res.Configuration
import android.os.Build
import androidx.core.graphics.ColorUtils
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.net.URLEncoder
import java.text.DateFormat
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject


data class WidgetPayload(
  val headerTitle: String,
  val dateLabel: String,
  val inboxLabel: String,
  val inboxCount: Int,
  val subtitle: String,
  val items: List<Item>,
  val sections: List<Section>,
  val lists: Map<String, ListPayload>,
  val listTitles: Map<String, String>,
  val savedFilters: List<SavedFilterOption>,
  val contexts: List<SavedFilterOption> = emptyList(),
  val tags: List<SavedFilterOption> = emptyList(),
  val emptyMessage: String,
  val focusUri: String,
  val themeMode: String,
  val palette: Palette?,
  val quickCapture: QuickCaptureLabels,
  val taskPeek: TaskPeekLabels,
  val chooseListLabel: String = "Change",
  val viewAllLabel: String = "View all {{count}} tasks",
  val prioritiesEnabled: Boolean = true,
  val upcomingDays: UpcomingDays? = null,
  val captureDestinations: CaptureDestinations? = null,
  val appLocked: Boolean = false,
) {
  data class CaptureDestination(val kind: String, val id: String? = null, val sectionId: String? = null) {
    companion object {
      fun parse(json: JSONObject?): CaptureDestination? {
        json ?: return null
        val kind = json.optString("kind")
        val fields = json.keys().asSequence().toSet()
        if (kind == "none" && fields == setOf("kind")) return CaptureDestination(kind)
        val id = json.opt("id") as? String ?: return null
        if (id.isBlank() || id != id.trim() || id.length > 500) return null
        if (kind == "area" && fields == setOf("kind", "id")) return CaptureDestination(kind, id)
        if (kind != "project" || fields.any { it !in setOf("kind", "id", "sectionId") }) return null
        val sectionId = if (json.has("sectionId")) json.opt("sectionId") as? String ?: return null else null
        if (sectionId != null && (sectionId.isBlank() || sectionId != sectionId.trim() || sectionId.length > 500)) return null
        return CaptureDestination(kind, id, sectionId)
      }
    }
  }
  data class CaptureArea(val id: String, val name: String)
  data class CaptureProject(val id: String, val title: String, val areaId: String? = null)
  data class CaptureSection(val id: String, val title: String, val projectId: String)
  data class CaptureDestinationLabels(val destination: String, val none: String, val areas: String, val projects: String,
    val deferred: String, val unavailable: String, val search: String, val needsSelection: String)
  data class CaptureDestinations(val defaultDestination: CaptureDestination, val areas: List<CaptureArea>,
    val projects: List<CaptureProject>, val sections: List<CaptureSection>, val labels: CaptureDestinationLabels,
    val savedContexts: List<String> = emptyList(), val savedTags: List<String> = emptyList())

  data class DisplaySnapshot(val sourceTaskIds: Set<String>, val payload: WidgetPayload)

  data class Item(
    val id: String,
    val title: String,
    val dueLabel: String?,
    val dueEmphasis: Boolean,
    val openUri: String?,
    val priorityColor: Int?,
    val contextLabel: String?,
    val identityColor: Int?,
    val dueTone: DueTone,

    val description: String?,
    val contexts: List<String>,
    val tags: List<String>,
    val startLabel: String?,
    val priorityLabel: String?,
    val upcomingDate: String? = null,
    val upcomingLabel: String? = null,
    val statusLabel: String? = null,
    val showStatus: Boolean = false,
    val canComplete: Boolean = true,
  )

  enum class DueTone { OVERDUE, TODAY, NORMAL }


  data class Section(val title: String, val detail: String?, val items: List<Item>, val key: String? = null)


  data class ListPayload(
    val title: String,
    val dateLabel: String?,
    val sections: List<Section>,
    val items: List<Item>,
    val openUri: String? = null,
    val totalCount: Int? = null,
  ) {
    fun taskIds(): Set<String> {
      val ids = HashSet<String>()
      items.forEach { if (it.id.isNotEmpty()) ids.add(it.id) }
      sections.forEach { section -> section.items.forEach { if (it.id.isNotEmpty()) ids.add(it.id) } }
      return ids
    }

    fun renderedTaskCount(): Int =
      (if (sections.isEmpty()) items else sections.flatMap { it.items }).distinctBy { it.id }.size

    fun eligibleTaskCount(): Int = totalCount ?: renderedTaskCount()
  }

  data class SavedFilterOption(val id: String, val name: String)


  data class UpcomingDays(val today: String, val tomorrow: String, val weekdays: List<String>, val dayFirst: Boolean)

  data class Palette(
    val background: Int,
    val card: Int,
    val text: Int,
    val mutedText: Int,
    val accent: Int,
    val onAccent: Int,
    val border: Int,
    val warning: Int,
  ) {
    val accentText: Int get() = readableOn(background, accent, text)
  }

  data class TaskPeekLabels(
    val complete: String,
    val open: String,
    val start: String,
    val due: String,
    val priority: String,
  )

  data class QuickCaptureLabels(
    val title: String,
    val placeholder: String,
    val save: String,
    val cancel: String,
    val added: String,
    val audioEnabled: Boolean = false,
    val audioRecord: String,
    val audioStop: String,
    val audioRecording: String,
    val audioReady: String,
    val audioSaved: String,
    val audioError: String,
    val audioPermissionDenied: String,
    val descriptionPlaceholder: String = "Description (optional)",
    val statusLabel: String = "Status",
    val statusLabels: Map<String, String> = mapOf("inbox" to "Inbox", "next" to "Next Actions", "waiting" to "Waiting For", "someday" to "Someday/Maybe"),
    val queued: String = "Saved. Your task will be added when Mindwtr opens.",
    val linesTitle: String = "Create {{count}} tasks?",
    val linesMore: String = "+{{count}} more",
    val linesCreate: String = "Create tasks",
    val linesOneTask: String = "Create as one task",
    val saveFailed: String = "Could not save the task.",
  )


  val usesSystemColors: Boolean get() = palette == null || themeMode == "system"

  fun resolvedPalette(context: Context): Palette? = when {
    themeMode == "system-oled" -> if (
      (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    ) OLED_PALETTE else null
    usesSystemColors -> null
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && themeMode == "material3-light" -> wallpaperPalette(context, dark = false)
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && themeMode == "material3-dark" -> wallpaperPalette(context, dark = true)
    else -> palette
  }

  private fun wallpaperPalette(context: Context, dark: Boolean): Palette {
    fun tone(id: Int) = context.getColor(id)
    val accent = tone(if (dark) android.R.color.system_accent1_200 else android.R.color.system_accent1_600)
    val warning = wallpaperWarning(accent, dark)
    return if (dark) Palette(
      background = tone(android.R.color.system_neutral1_900), card = tone(android.R.color.system_neutral1_800),
      text = tone(android.R.color.system_neutral1_100), mutedText = tone(android.R.color.system_neutral2_200),
      accent = accent, onAccent = tone(android.R.color.system_accent1_800),
      border = tone(android.R.color.system_neutral2_700), warning = warning,
    ) else Palette(
      background = tone(android.R.color.system_neutral1_50), card = tone(android.R.color.system_neutral1_10),
      text = tone(android.R.color.system_neutral1_900), mutedText = tone(android.R.color.system_neutral2_700),
      accent = accent, onAccent = tone(android.R.color.system_accent1_0),
      border = tone(android.R.color.system_neutral2_200), warning = warning,
    )
  }


  fun allTaskIds(): Set<String> {
    val ids = HashSet<String>()
    items.forEach { ids.add(it.id) }
    sections.forEach { section -> section.items.forEach { ids.add(it.id) } }
    lists.values.forEach { list ->
      list.items.forEach { ids.add(it.id) }
      list.sections.forEach { section -> section.items.forEach { ids.add(it.id) } }
    }
    ids.remove("")
    return ids
  }


  fun displaySnapshot(hiddenTaskIds: Set<String>, timeZone: TimeZone = TimeZone.getDefault(), now: Date = Date()): DisplaySnapshot {
    if (hiddenTaskIds.isEmpty() && lists.keys.none { WidgetListStore.baseListId(it) == UPCOMING_LIST_ID }) return DisplaySnapshot(allTaskIds(), this)
    fun visible(items: List<Item>): List<Item> = items.filterNot { it.id in hiddenTaskIds }
    fun visible(sections: List<Section>): List<Section> = sections.mapNotNull { section ->
      val groupCount = section.detail?.toIntOrNull()?.takeIf {
        section.key?.substringBefore(":") in setOf("context", "project", "priority", "area", "tag", "energy", "person")
      }
      val hidden = section.items.filter { it.id in hiddenTaskIds }.distinctBy { it.id }.size
      section.copy(items = visible(section.items), detail = groupCount?.let { (it - hidden).coerceAtLeast(0).toString() } ?: section.detail)
        .takeIf { it.items.isNotEmpty() }
    }
    fun visible(list: ListPayload): ListPayload {
      val hiddenInList = list.taskIds().count { it in hiddenTaskIds }
      val visibleSections = visible(list.sections)
      val visibleItems = visible(list.items)
      val visibleRowCount = (if (visibleSections.isEmpty()) visibleItems else visibleSections.flatMap { it.items }).distinctBy { it.id }.size
      return list.copy(
        sections = visibleSections,
        items = visibleItems,
        totalCount = list.totalCount?.let { (it - hiddenInList).coerceAtLeast(visibleRowCount) },
      )
    }
    return DisplaySnapshot(
      sourceTaskIds = allTaskIds(),
      payload = copy(
        items = visible(items),
        sections = visible(sections),
        lists = lists.mapValues { (id, list) ->
          val unhidden = visible(list)
          if (WidgetListStore.baseListId(id) == UPCOMING_LIST_ID) unhidden.upcomingSnapshot(timeZone, now) else unhidden
        },
      ),
    )
  }

  private fun ListPayload.upcomingSnapshot(timeZone: TimeZone, now: Date): ListPayload {

    fun preview(items: List<Item>): List<Item> = items.map { item ->
      val raw = item.upcomingDate ?: return@map item
      val date = parseUpcomingDate(raw, timeZone) ?: return@map item

      val day = upcomingDays?.let { upcomingDayLabel(date, !DATE_ONLY.matches(raw), it, now, timeZone) }
      item.copy(
        dueLabel = if (day != null && item.upcomingLabel != null) "${item.upcomingLabel} $day" else item.dueLabel,
        dueEmphasis = false,
        dueTone = DueTone.NORMAL,
      )
    }
    val nextItems = preview(items)
    val nextSections = sections.mapNotNull { section ->
      section.copy(items = preview(section.items)).takeIf { it.items.isNotEmpty() }
    }
    return copy(
      items = nextItems,
      sections = nextSections,
    )
  }


  fun itemFor(taskId: String): Item? {
    if (taskId.isEmpty()) return null
    items.firstOrNull { it.id == taskId }?.let { return it }
    sections.forEach { section -> section.items.firstOrNull { it.id == taskId }?.let { return it } }
    lists.values.forEach { list ->
      list.items.firstOrNull { it.id == taskId }?.let { return it }
      list.sections.forEach { section -> section.items.firstOrNull { it.id == taskId }?.let { return it } }
    }
    return null
  }


  fun titleFor(listId: String): String? =
    if (appLocked) null else lists[listId]?.title
      ?: WidgetListStore.grouping(listId)?.second?.let(::titleFor)
      ?: listTitles[listId]
      ?: savedFilters.firstOrNull { listId == WidgetListStore.FILTER_PREFIX + it.id }?.name
      ?: (contexts + tags).firstOrNull { it.id == listId }?.name
      ?: listId.substringAfter(":").takeIf { WidgetListStore.isTokenList(listId) && navigableListIdOrNull(listId) != null }
      ?: "Upcoming".takeIf { listId == UPCOMING_LIST_ID }


  fun resolvedListId(listId: String): String =
    navigableListIdOrNull(listId)?.takeIf {
      !WidgetListStore.baseListId(it).startsWith(WidgetListStore.PROJECT_PREFIX) || titleFor(it) != null
    }
      ?: WidgetListStore.DEFAULT_LIST


  fun listFor(listId: String): ListPayload =
    lists[listId]
      ?: (if (listId == WidgetListStore.DEFAULT_LIST) null else titleFor(listId)?.let { ListPayload(it, null, emptyList(), emptyList()) })
      ?: lists[WidgetListStore.DEFAULT_LIST]
      ?: ListPayload(headerTitle, dateLabel, sections, items)


  fun compactListId(): String {
    val focus = listFor(WidgetListStore.DEFAULT_LIST)
    val next = lists[NEXT_LIST_ID]
    return if (!focus.hasRows() && next?.hasRows() == true) NEXT_LIST_ID else WidgetListStore.DEFAULT_LIST
  }


  fun openUriFor(listId: String): String {
    val safeFocusUri = listAppUriOrNull(focusUri, WidgetListStore.DEFAULT_LIST) ?: DEFAULT_FOCUS_URI
    val validListId = resolvedListId(listId)
    lists[validListId]?.openUri?.let { return it }
    val baseListId = WidgetListStore.baseListId(validListId)
    return when (baseListId) {
      WidgetListStore.DEFAULT_LIST -> safeFocusUri
      "inbox" -> "mindwtr:///inbox"
      NEXT_LIST_ID -> listRoute(baseListId)
      "waiting" -> "mindwtr:///waiting"
      "someday" -> "mindwtr:///someday"
      else -> listRoute(baseListId)
    }
  }

  private fun listRoute(listId: String): String =
    "mindwtr:///widget-list/${URLEncoder.encode(listId, Charsets.UTF_8.name()).replace("+", "%20")}"

  private fun ListPayload.hasRows(): Boolean = items.isNotEmpty() || sections.any { it.items.isNotEmpty() }

  fun formatViewAllLabel(count: Int): String = viewAllLabel
    .replace("{{count}}", count.toString())
    .replace("{count}", count.toString())

  companion object {
    private val OLED_PALETTE = Palette(
      background = 0xFF000000.toInt(), card = 0xFF000000.toInt(),
      text = 0xFFE5E7EB.toInt(), mutedText = 0xFF9CA3AF.toInt(),
      accent = 0xFF4F9DFF.toInt(), onAccent = 0xFF000000.toInt(),
      border = 0xFF374151.toInt(), warning = 0xFFFBBF24.toInt(),
    )

    internal val LIGHT_THEME_PALETTE = Palette(
      background = 0xFFF8FAFC.toInt(), card = 0xFFFFFFFF.toInt(),
      text = 0xFF0F172A.toInt(), mutedText = 0xFF475569.toInt(),
      accent = 0xFF2563EB.toInt(), onAccent = 0xFFFFFFFF.toInt(),
      border = 0xFFCBD5E1.toInt(), warning = 0xFFD97706.toInt(),
    )
    internal val DARK_THEME_PALETTE = Palette(
      background = 0xFF111827.toInt(), card = 0xFF1F2937.toInt(),
      text = 0xFFF9FAFB.toInt(), mutedText = 0xFFCBD5E1.toInt(),
      accent = 0xFF2563EB.toInt(), onAccent = 0xFFFFFFFF.toInt(),
      border = 0xFF374151.toInt(), warning = 0xFFF59E0B.toInt(),
    )
    const val DEFAULT_FOCUS_URI = "mindwtr:///focus"
    const val NEXT_LIST_ID = "next"
    const val UPCOMING_LIST_ID = "upcoming"
    const val MAX_ITEMS = 200
    private const val MAX_LIST_ID_LENGTH = 1_024
    private val FIXED_LIST_IDS = setOf(
      WidgetListStore.DEFAULT_LIST, WidgetListStore.FOCUS_AVAILABLE_LIST, "inbox", NEXT_LIST_ID, UPCOMING_LIST_ID, "waiting", "someday",
    )
    private val DATE_ONLY = Regex("""\d{4}-\d{2}-\d{2}""")
    private val DATE_TIME = Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?""")

    private const val DAY_MS = 24L * 60 * 60 * 1000


    fun upcomingDayLabel(
      date: Date,
      hasTime: Boolean,
      days: UpcomingDays,
      now: Date,
      timeZone: TimeZone,
      locale: Locale = Locale.getDefault(),
    ): String {
      fun epochDay(value: Date): Long = Math.floorDiv(value.time + timeZone.getOffset(value.time), DAY_MS)
      val day = epochDay(date)
      val ahead = day - epochDay(now)
      val calendar = java.util.Calendar.getInstance(timeZone).apply { time = date }
      val month = calendar.get(java.util.Calendar.MONTH) + 1
      val dayOfMonth = calendar.get(java.util.Calendar.DAY_OF_MONTH)
      val label = when {
        ahead == 0L -> days.today
        ahead == 1L -> days.tomorrow
        ahead in 2..6 -> days.weekdays[Math.floorMod(day + 4, 7L).toInt()]
        days.dayFirst -> "$dayOfMonth/$month"
        else -> "$month/$dayOfMonth"
      }
      if (!hasTime) return label
      val time = DateFormat.getTimeInstance(DateFormat.SHORT, locale).apply { this.timeZone = timeZone }
      return "$label ${time.format(date)}"
    }

    private fun parseCaptureDestinations(json: JSONObject?): CaptureDestinations? {
      json ?: return null
      val destination = CaptureDestination.parse(json.optJSONObject("defaultDestination")) ?: return null
      val areaArray = json.optJSONArray("areas") ?: return null
      val projectArray = json.optJSONArray("projects") ?: return null
      val sectionArray = json.optJSONArray("sections") ?: return null
      fun text(row: JSONObject, field: String): String? = (row.opt(field) as? String)?.takeIf { it.isNotBlank() && it.length <= 2000 }
      val areas = (0 until areaArray.length()).map { index ->
        val row = areaArray.optJSONObject(index) ?: return null
        CaptureArea(text(row, "id") ?: return null, text(row, "name") ?: return null)
      }
      val projects = (0 until projectArray.length()).map { index ->
        val row = projectArray.optJSONObject(index) ?: return null
        CaptureProject(text(row, "id") ?: return null, text(row, "title") ?: return null, text(row, "areaId"))
      }
      val sections = (0 until sectionArray.length()).map { index ->
        val row = sectionArray.optJSONObject(index) ?: return null
        CaptureSection(text(row, "id") ?: return null, text(row, "title") ?: return null, text(row, "projectId") ?: return null)
      }
      if (sections.any { section -> projects.none { it.id == section.projectId } }) return null
      if (destination.kind == "area" && areas.none { it.id == destination.id }) return null
      if (destination.kind == "project" && (projects.none { it.id == destination.id }
          || (destination.sectionId != null && sections.none { it.id == destination.sectionId && it.projectId == destination.id }))) return null
      val copy = json.optJSONObject("labels") ?: JSONObject()
      fun label(field: String, fallback: String) = text(copy, field) ?: fallback
      return CaptureDestinations(destination, areas, projects, sections, CaptureDestinationLabels(
        label("destination", "Destination"), label("none", "None"), label("areas", "Areas"), label("projects", "Projects"),
        label("deferred", "Deferred"), label("unavailable", "Destination unavailable"), label("search", "Search"),
        label("needsSelection", "Choose a destination to save.")),
        parseStrings(json.optJSONArray("savedContexts")), parseStrings(json.optJSONArray("savedTags")))
    }

    private fun parseUpcomingDays(json: JSONObject?): UpcomingDays? {
      json ?: return null
      val weekdays = json.optJSONArray("weekdays")?.let { array -> (0 until array.length()).map { array.optString(it) } }
      val today = json.optString("today").trim()
      val tomorrow = json.optString("tomorrow").trim()
      if (today.isEmpty() || tomorrow.isEmpty() || weekdays?.size != 7 || weekdays.any { it.isBlank() }) return null
      return UpcomingDays(today, tomorrow, weekdays, json.optBoolean("dayFirst", false))
    }

    private fun parseUpcomingDate(raw: String, timeZone: TimeZone): Date? {
      val pattern = when {
        DATE_ONLY.matches(raw) -> "yyyy-MM-dd'T'HH:mm"
        DATE_TIME.matches(raw) -> "yyyy-MM-dd'T'HH:mm" +
          (if (raw.getOrNull(16) == ':') ":ss" else "") +
          (if ('.' in raw) ".SSS" else "") +
          (if (raw.endsWith('Z') || raw.drop(10).contains('+') || raw.drop(10).contains('-')) "XXX" else "")
        else -> return null
      }

      val normalized = if (DATE_ONLY.matches(raw)) "${raw}T12:00"
      else raw.replace(Regex("""\.(\d{1,3})(?=Z|[+-]|$)""")) { ".${it.groupValues[1].padEnd(3, '0')}" }
      val parser = SimpleDateFormat(pattern, Locale.ROOT).apply {
        isLenient = false
        this.timeZone = timeZone
      }
      val position = ParsePosition(0)
      return parser.parse(normalized, position)?.takeIf { position.index == normalized.length }
    }

    val EMPTY = WidgetPayload(
      headerTitle = "Today's Focus",
      dateLabel = "",
      inboxLabel = "Inbox",
      inboxCount = 0,
      subtitle = "Inbox: 0",
      items = emptyList(),
      sections = emptyList(),
      lists = emptyMap(),
      listTitles = emptyMap(),
      savedFilters = emptyList(),
      emptyMessage = "All clear",
      focusUri = DEFAULT_FOCUS_URI,
      themeMode = "system",
      palette = null,
      quickCapture = QuickCaptureLabels(
        title = "Quick capture",
        placeholder = "Add a task… use @context +Project #tag",
        save = "Save",
        cancel = "Cancel",
        added = "Task added to Mindwtr.",
        audioEnabled = false,
        audioRecord = "Record audio",
        audioStop = "Stop recording",
        audioRecording = "Recording...",
        audioReady = "Recording ready to save.",
        audioSaved = "Saved. Audio will be transcribed when you open Mindwtr.",
        audioError = "We could not record audio. Please try again.",
        audioPermissionDenied = "Enable microphone access to record audio captures.",
      ),
      taskPeek = TaskPeekLabels(
        complete = "Complete",
        open = "Open",
        start = "Start",
        due = "Due date",
        priority = "Priority",
      ),
    )

    fun parse(json: String): WidgetPayload? {
      val root = try {
        JSONObject(json)
      } catch (error: JSONException) {
        return null
      }
      val defaults = EMPTY
      val items = parseItems(root.optJSONArray("items"))
      val sections = parseSections(root.optJSONArray("sections"))
      val lists = LinkedHashMap<String, ListPayload>()
      root.optJSONObject("lists")?.let { listsJson ->
        for (key in listsJson.keys()) {
          val list = listsJson.optJSONObject(key) ?: continue
          val listSections = parseSections(list.optJSONArray("sections"))
          val listItems = parseItems(list.optJSONArray("items"))
          val rowCount = (if (listSections.isEmpty()) listItems else listSections.flatMap { it.items }).distinctBy { it.id }.size
          lists[key] = ListPayload(
            title = list.stringOr("title", key),
            dateLabel = list.optString("dateLabel").trim().takeIf { it.isNotEmpty() && !list.isNull("dateLabel") },
            sections = listSections,
            items = listItems,
            openUri = listAppUriOrNull(list.optString("openUri"), key),
            totalCount = list.optInt("totalCount", -1).takeIf { it >= 0 }?.coerceAtLeast(rowCount),
          )
        }
      }
      val listTitles = LinkedHashMap<String, String>()
      root.optJSONObject("listTitles")?.let { titles -> for (key in titles.keys()) listTitles[key] = titles.optString(key) }
      val savedFilters = ArrayList<SavedFilterOption>()
      root.optJSONArray("savedFilters")?.let { list ->
        for (index in 0 until list.length()) {
          val filter = list.optJSONObject(index) ?: continue
          val id = filter.optString("id").trim()
          val name = filter.optString("name").trim()
          if (id.isEmpty() || name.isEmpty()) continue
          savedFilters.add(SavedFilterOption(id, name))
        }
      }

      val focusUri = appUriOrNull(root.optString("focusUri")) ?: DEFAULT_FOCUS_URI
      val labels = root.optJSONObject("quickCapture")
      val quickCapture = QuickCaptureLabels(
        title = labels.stringOr("title", defaults.quickCapture.title),

        placeholder = if (labels?.optJSONObject("statusLabels") != null) labels.stringOr("placeholder", defaults.quickCapture.placeholder)
          else defaults.quickCapture.placeholder,
        statusLabel = labels.stringOr("statusLabel", defaults.quickCapture.statusLabel),
        statusLabels = defaults.quickCapture.statusLabels.mapValues { (status, fallback) ->
          labels?.optJSONObject("statusLabels").stringOr(status, fallback)
        },
        queued = labels.stringOr("queued", defaults.quickCapture.queued),
        linesTitle = labels.stringOr("linesTitle", defaults.quickCapture.linesTitle),
        linesMore = labels.stringOr("linesMore", defaults.quickCapture.linesMore),
        linesCreate = labels.stringOr("linesCreate", defaults.quickCapture.linesCreate),
        linesOneTask = labels.stringOr("linesOneTask", defaults.quickCapture.linesOneTask),
        saveFailed = labels.stringOr("saveFailed", defaults.quickCapture.saveFailed),
        descriptionPlaceholder = labels.stringOr("descriptionPlaceholder", defaults.quickCapture.descriptionPlaceholder),
        save = labels.stringOr("save", defaults.quickCapture.save),
        cancel = labels.stringOr("cancel", defaults.quickCapture.cancel),
        added = labels.stringOr("added", defaults.quickCapture.added),
        audioEnabled = labels?.optBoolean("audioEnabled", false) ?: false,
        audioRecord = labels.stringOr("audioRecord", defaults.quickCapture.audioRecord),
        audioStop = labels.stringOr("audioStop", defaults.quickCapture.audioStop),
        audioRecording = labels.stringOr("audioRecording", defaults.quickCapture.audioRecording),
        audioReady = labels.stringOr("audioReady", defaults.quickCapture.audioReady),
        audioSaved = labels.stringOr("audioSaved", defaults.quickCapture.audioSaved),
        audioError = labels.stringOr("audioError", defaults.quickCapture.audioError),
        audioPermissionDenied = labels.stringOr("audioPermissionDenied", defaults.quickCapture.audioPermissionDenied),
      )
      val peek = root.optJSONObject("taskPeek")
      val taskPeek = TaskPeekLabels(
        complete = peek.stringOr("complete", defaults.taskPeek.complete),
        open = peek.stringOr("open", defaults.taskPeek.open),
        start = peek.stringOr("start", defaults.taskPeek.start),
        due = peek.stringOr("due", defaults.taskPeek.due),
        priority = peek.stringOr("priority", defaults.taskPeek.priority),
      )
      val inboxLabel = root.stringOr("inboxLabel", defaults.inboxLabel)
      val inboxCount = maxOf(0, root.optInt("inboxCount", 0))
      val appLocked = root.optBoolean("appLocked")
      return WidgetPayload(
        headerTitle = root.stringOr("headerTitle", defaults.headerTitle),
        chooseListLabel = root.stringOr("chooseListLabel", defaults.chooseListLabel),
        dateLabel = root.stringOr("dateLabel", defaults.dateLabel),
        inboxLabel = inboxLabel,
        inboxCount = inboxCount,


        subtitle = if (appLocked) "" else root.stringOr("subtitle", "$inboxLabel: $inboxCount"),
        items = items,
        sections = sections,
        lists = lists,
        listTitles = listTitles,
        savedFilters = savedFilters,
        contexts = parseTokenOptions(root, "contexts", WidgetListStore.CONTEXT_PREFIX),
        captureDestinations = parseCaptureDestinations(root.optJSONObject("captureDestinations")),
        tags = parseTokenOptions(root, "tags", WidgetListStore.TAG_PREFIX),
        emptyMessage = root.stringOr("emptyMessage", defaults.emptyMessage),
        focusUri = focusUri,
        themeMode = root.stringOr("themeMode", "system"),
        palette = parsePalette(root.optJSONObject("palette")),
        quickCapture = quickCapture,
        taskPeek = taskPeek,
        viewAllLabel = root.stringOr("viewAllLabel", defaults.viewAllLabel),
        prioritiesEnabled = root.optBoolean("prioritiesEnabled", true),
        upcomingDays = parseUpcomingDays(root.optJSONObject("upcomingDays")),
        appLocked = appLocked,
      )
    }

    private fun parseSections(json: JSONArray?): List<Section> {
      val sections = ArrayList<Section>()
      if (json == null) return sections
      var remaining = MAX_ITEMS
      for (index in 0 until json.length()) {
        if (remaining <= 0) break
        val section = json.optJSONObject(index) ?: continue
        val sectionItems = parseItems(section.optJSONArray("items"), remaining)
        if (sectionItems.isEmpty()) continue
        sections.add(Section(section.stringOr("title", ""), section.optString("detail").trim().takeIf { it.isNotEmpty() && !section.isNull("detail") },
          sectionItems, section.optString("key").trim().takeIf { it.isNotEmpty() && !section.isNull("key") }))
        remaining -= sectionItems.size
      }
      return sections
    }

    private fun parseItems(json: JSONArray?, maxItems: Int = MAX_ITEMS): List<Item> {
      val items = ArrayList<Item>()
      if (json == null) return items
      for (index in 0 until minOf(json.length(), maxItems)) {
        val item = json.optJSONObject(index) ?: continue
        val title = item.optString("title").trim()
        if (title.isEmpty()) continue
        items.add(
          Item(
            id = item.optString("id").trim(),
            title = title,
            dueLabel = item.optString("dueLabel").trim().takeIf { it.isNotEmpty() && !item.isNull("dueLabel") },
            dueEmphasis = item.optBoolean("dueEmphasis", false),
            openUri = appUriOrNull(item.optString("openUri")),
            priorityColor = parseHexColor(item.optString("priorityColor")),
            contextLabel = item.optString("contextLabel").trim().takeIf { it.isNotEmpty() && !item.isNull("contextLabel") },
            identityColor = parseHexColor(item.optString("identityColor")),
            dueTone = when (item.optString("dueTone")) {
              "overdue" -> DueTone.OVERDUE
              "today" -> DueTone.TODAY
              else -> if (item.optBoolean("dueEmphasis", false)) DueTone.TODAY else DueTone.NORMAL
            },
            description = item.optString("description").trim().takeIf { it.isNotEmpty() && !item.isNull("description") },
            contexts = parseStrings(item.optJSONArray("contexts")),
            tags = parseStrings(item.optJSONArray("tags")),
            startLabel = item.optString("startLabel").trim().takeIf { it.isNotEmpty() && !item.isNull("startLabel") },
            priorityLabel = item.optString("priorityLabel").trim().takeIf { it.isNotEmpty() && !item.isNull("priorityLabel") },
            upcomingDate = item.optString("upcomingDate").takeIf { !item.isNull("upcomingDate") },
            upcomingLabel = item.optString("upcomingLabel").trim().takeIf { it.isNotEmpty() && !item.isNull("upcomingLabel") },
            statusLabel = item.optString("statusLabel").trim().takeIf { it.isNotEmpty() && !item.isNull("statusLabel") },
            showStatus = item.optBoolean("showStatus", false),
            canComplete = item.optBoolean("canComplete", true),
          ),
        )
      }
      return items
    }

    private fun parseStrings(json: JSONArray?): List<String> {
      if (json == null) return emptyList()
      val values = ArrayList<String>()
      for (index in 0 until json.length()) {
        val value = json.optString(index).trim()
        if (value.isNotEmpty()) values.add(value)
      }
      return values
    }

    private fun parsePalette(json: JSONObject?): Palette? {
      if (json == null) return null
      val background = parseHexColor(json.optString("background")) ?: return null
      val text = parseHexColor(json.optString("text")) ?: return null
      return Palette(
        background = background,
        card = parseHexColor(json.optString("card")) ?: background,
        text = text,
        mutedText = parseHexColor(json.optString("mutedText")) ?: text,
        accent = parseHexColor(json.optString("accent")) ?: text,
        onAccent = parseHexColor(json.optString("onAccent")) ?: background,
        border = parseHexColor(json.optString("border")) ?: (parseHexColor(json.optString("mutedText")) ?: text),
        warning = parseHexColor(json.optString("warning")) ?: (parseHexColor(json.optString("accent")) ?: text),
      )
    }

    fun appUriOrNull(value: String?): String? = value?.takeIf { it.startsWith("mindwtr:") }


    private fun listAppUriOrNull(value: String?, listId: String): String? {
      val validListId = navigableListIdOrNull(listId)?.let(WidgetListStore::baseListId) ?: return null
      val candidate = value?.trim()?.takeIf { it.length in 1..MAX_LIST_URI_LENGTH } ?: return null
      val uri = try {
        URI(candidate)
      } catch (_: URISyntaxException) {
        return null
      }
      if (uri.scheme != "mindwtr" || uri.isOpaque || uri.rawAuthority != null || uri.rawQuery != null || uri.rawFragment != null) return null
      val routedListId = when (val path = uri.rawPath) {
        "/focus" -> WidgetListStore.DEFAULT_LIST
        "/inbox" -> "inbox"
        "/waiting" -> "waiting"
        "/someday" -> "someday"
        else -> {
          val segment = path?.removePrefix(LIST_ROUTE_PREFIX)?.takeIf { path.startsWith(LIST_ROUTE_PREFIX) && it.isNotEmpty() && !it.contains('/') }
            ?: return null
          val decoded = try {
            URLDecoder.decode(segment, Charsets.UTF_8.name())
          } catch (_: IllegalArgumentException) {
            return null
          }
          decoded.takeIf {
            it == NEXT_LIST_ID || it == UPCOMING_LIST_ID || it.startsWith(WidgetListStore.FILTER_PREFIX) || it.startsWith(WidgetListStore.PROJECT_PREFIX) || WidgetListStore.isTokenList(it)
          }
            ?: return null
        }
      }
      return candidate.takeIf { routedListId == validListId }
    }


    fun parseHexColor(value: String?): Int? {
      val hex = value?.trim()?.removePrefix("#") ?: return null
      val digits = when (hex.length) {
        6 -> "FF$hex"
        8 -> hex.substring(6, 8) + hex.substring(0, 6)
        else -> return null
      }
      return digits.toLongOrNull(16)?.toInt()
    }

    private fun JSONObject?.stringOr(key: String, fallback: String): String {
      val value = this?.optString(key)?.trim()
      return if (value.isNullOrEmpty()) fallback else value
    }

    private const val MAX_LIST_URI_LENGTH = 12_512
    private const val LIST_ROUTE_PREFIX = "/widget-list/"

    private fun parseTokenOptions(root: JSONObject, field: String, prefix: String): List<SavedFilterOption> {
      val list = root.optJSONArray(field) ?: return emptyList()
      return (0 until list.length()).mapNotNull { index ->
        val option = list.optJSONObject(index) ?: return@mapNotNull null
        val id = option.optString("id")
        val name = option.optString("name")
        if (id.startsWith(prefix) && navigableListIdOrNull(id) != null && name.isNotBlank()) SavedFilterOption(id, name) else null
      }.distinctBy { it.id }
    }

    private fun navigableListIdOrNull(listId: String): String? = when {
      listId.startsWith("group:") && listId.length <= MAX_LIST_ID_LENGTH * 12 + 32 ->
        WidgetListStore.grouping(listId)?.second?.let(::navigableListIdOrNull)?.let { listId }
      listId in FIXED_LIST_IDS -> listId
      WidgetListStore.isTokenList(listId) &&
        listId.length <= MAX_LIST_ID_LENGTH && listId.substringAfter(":").isNotBlank() &&
        listId.none(Char::isISOControl) -> listId
      listId.startsWith(WidgetListStore.FILTER_PREFIX) &&
        listId.length <= MAX_LIST_ID_LENGTH &&
        listId.removePrefix(WidgetListStore.FILTER_PREFIX).isNotBlank() &&
        listId.none(Char::isISOControl) -> listId
      listId.startsWith(WidgetListStore.PROJECT_PREFIX) &&
        listId.length <= MAX_LIST_ID_LENGTH &&
        listId.removePrefix(WidgetListStore.PROJECT_PREFIX).isNotBlank() &&
        listId.none(Char::isISOControl) -> listId
      else -> null
    }
  }
}


internal const val READABLE_CONTRAST = 4.5

internal fun readableOn(background: Int, color: Int, text: Int): Int = (0..10)
  .map { step -> ColorUtils.blendARGB(color, text, step / 10f) }
  .firstOrNull { ColorUtils.calculateContrast(it, ColorUtils.setAlphaComponent(background, 255)) >= READABLE_CONTRAST } ?: text

internal fun wallpaperWarning(accent: Int, dark: Boolean): Int {
  fun lab(color: Int) = DoubleArray(3).also { ColorUtils.colorToLAB(color, it) }
  val usual = if (dark) 0xFFF2C16E.toInt() else 0xFF8C5A00.toInt()
  if (ColorUtils.distanceEuclidean(lab(usual), lab(accent)) >= 25.0) return usual
  return if (dark) 0xFFFF9F43.toInt() else 0xFFA04100.toInt()
}

object WidgetPayloadStore {
  const val PREFS_NAME = "mindwtr_widget"
  const val KEY_PAYLOAD = "payload"
  private const val KEY_APP_LOCKED = "appLocked"

  fun readRaw(context: Context): String? =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_PAYLOAD, null)

  fun read(context: Context): WidgetPayload =
    readRaw(context)?.let { WidgetPayload.parse(it) } ?: WidgetPayload.EMPTY


  fun write(context: Context, json: String): Boolean =


    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().putString(KEY_PAYLOAD, json).commit()

  fun publish(context: Context, json: String): Boolean {
    val appLocked = try { JSONObject(json).optBoolean("appLocked") } catch (_: JSONException) { true }
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
      .putString(KEY_PAYLOAD, json).putBoolean(KEY_APP_LOCKED, appLocked).commit()
  }

  fun publishedAppLock(context: Context): Boolean? =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).all[KEY_APP_LOCKED] as? Boolean


  fun incrementInboxCount(context: Context) {
    val raw = readRaw(context) ?: return
    val next = incrementInboxCount(raw) ?: return
    write(context, next)
  }

  fun incrementInboxCount(json: String): String? {
    val root = try {
      JSONObject(json)
    } catch (error: JSONException) {
      return null
    }
    if (root.optBoolean("appLocked")) return null
    val inboxLabel = root.optString("inboxLabel").trim().ifEmpty { WidgetPayload.EMPTY.inboxLabel }
    val previousCount = maxOf(0, root.optInt("inboxCount", 0))
    val nextCount = previousCount + 1
    val previousPrefix = "$inboxLabel: $previousCount"
    val publishedSubtitle = root.optString("subtitle").trim()
    val curatedSuffix = publishedSubtitle
      .takeIf { it.startsWith(previousPrefix) }
      ?.removePrefix(previousPrefix)
      .orEmpty()
    root.put("inboxCount", nextCount)


    root.put("subtitle", "$inboxLabel: $nextCount$curatedSuffix")
    return root.toString()
  }
}
