package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder


class RestoredDraftTest {
    private val date = JSONObject().put("value", "null").put("label", "").put("hasTime", false).put("dateOnly", "null")
        .put("picker", JSONObject().put("date", "").put("time", "")).put("quickDates", JSONArray())

    private fun rows(vararg titles: Pair<String, String>) = JSONArray(titles.map { (id, title) -> JSONObject().put("id", id).put("title", title).put("isCompleted", false) })

    private fun model(contexts: String = "", checklist: JSONArray = JSONArray(), title: String = "Task", assignedTo: String = "", revision: String = "1") =
        EditorModel.of(JSONObject().put("version", 1).put("id", "t1").put("readOnly", false).put("focusStar", JSONObject())
            .put("draft", JSONObject().put("title", title).put("description", "Old note").put("contexts", contexts).put("tags", "").put("assignedTo", assignedTo))
            .put("layout", JSONObject().put("sections", JSONArray()).put("showSomedaySection", false)
                .put("recurrence", JSONObject().put("dailyInterval", 1).put("monthlyPattern", "date")))
            .put("options", JSONObject().apply {
                listOf("statuses", "priorities", "energyLevels", "recurrences", "timeEstimates", "projects", "sections", "areas", "somedaySections")
                    .forEach { put(it, JSONArray()) }
            })
            .put("fields", JSONObject().put("startTime", date).put("dueDate", date).put("reviewAt", date).put("dateIssue", "")
                .put("recurrence", JSONObject()).put("reminders", JSONObject()).put("timeEstimate", JSONObject())
                .put("timeSpent", JSONObject().put("enabled", false))),
            JSONObject().put("checklistBase", checklist).put("taskRevision", revision))

    @get:Rule val folder = TemporaryFolder()

    private fun EditorDrafts.keep(editor: TaskEditor, pending: JSONObject? = null) =
        write("key", editor.state().put("pending", pending), editor.model.takeIf { editor.dirty || editor.pending.isNotEmpty() })
    private fun reopened(editor: TaskEditor, fresh: EditorModel, pending: JSONObject? = null): RestoredEditor {
        EditorDrafts(folder.root).keep(editor, pending)
        return TaskEditor.restore(fresh, EditorDrafts(folder.root).read("key")!!)
    }
    private fun rowEdit(kind: String, index: Int, text: String? = null) =
        JSONObject().put("checklist", JSONObject().put("kind", kind).put("index", index).put("text", text)).toString()
    private fun TaskEditor.sent() = pending.map { currentChecklistEdit(checklistEditOf(it.edit)!!, checklistNow)!! }
    private fun titles(checklist: String) = JSONArray(checklist).let { list -> List(list.length()) { list.getJSONObject(it).getString("title") } }

    @Test fun textStillWaitingIsSavedAgainstTheValuesItWasTypedOver() {
        val typed = TaskEditor.open(model("@home"), moreOpen = false).typed("contexts", "@home, @work").typed("assignedTo", "Alex")
        val settle = { editor: TaskEditor -> editor.resolve("contexts", "@home, @work", "@home, @work").resolve("assignedTo", "Alex", "Alex") }
        val restarted = settle(reopened(typed, model("@home, @phone", title = "Synced", assignedTo = "Sam", revision = "2")).editor)

        assertEquals(settle(typed).base, restarted.base)
        assertEquals(settle(typed).patch, restarted.patch)
        assertEquals("\"@home\"", restarted.base["contexts"])
        assertEquals(setOf("contexts", "assignedTo"), restarted.patch.keys)
    }

    @Test fun aSecondRestartKeepsTheSameStartingValues() {
        val typed = TaskEditor.open(model("@home"), moreOpen = false).typed("contexts", "@home, @work")
        val again = reopened(reopened(typed, model("@home, @phone")).editor, model("@home, @phone, @car")).editor.resolve("contexts", "@home, @work", "@home, @work")

        assertEquals("\"@home\"", again.base["contexts"])
    }

    @Test fun aTaskWithoutEditsOpensWithItsNewValues() {
        val fresh = model("@home, @phone", rows("bread" to "bread"), title = "Synced", revision = "2")
        val restored = reopened(TaskEditor.open(model("@home"), moreOpen = false), fresh).editor

        assertEquals("Synced", restored.text("title"))
        assertEquals("2", restored.model.taskRevision)
        assertEquals(listOf("bread"), titles(restored.checklistNow))
    }

    @Test fun aWaitingRowEditFindsItsRowAfterTheListChanged() {
        val open = TaskEditor.open(model(checklist = rows("milk" to "milk", "eggs" to "eggs")), moreOpen = false)
        val fresh = model(checklist = rows("bread" to "bread", "milk" to "milk", "eggs" to "eggs"))
        for (edit in listOf(rowEdit("rename", 1, "Eggs x12"), rowEdit("toggle", 1), rowEdit("remove", 1), rowEdit("insertAfter", 1),
            JSONObject().put("checklist", JSONObject().put("kind", "move").put("from", 1).put("to", 0)).toString())) {
            val restored = reopened(open.queued(edit, null), fresh)
            val sent = restored.editor.sent().single()
            assertEquals(edit, "eggs", titles(restored.editor.checklistNow)[sent.optInt("index", sent.optInt("from"))])
            assertEquals(edit, false, restored.changesDropped)
        }
    }

    @Test fun anEditOfARowThatIsGoneIsDroppedAndItsTextStays() {
        val open = TaskEditor.open(model(checklist = rows("milk" to "milk", "eggs" to "eggs")), moreOpen = false)
        val typed = open.queued(rowEdit("rename", 0, "Milk"), null).queued(rowEdit("rename", 0, "Milk 2L"), null).queued(rowEdit("toggle", 1), null)
        val applied = open.withChecklist(rows("milk" to "Milk 2L", "eggs" to "eggs").toString()).queued(rowEdit("toggle", 1), null)
        for (editor in listOf(typed, applied)) {
            val restored = reopened(editor, model(checklist = rows("eggs" to "eggs")))
            assertEquals(true, restored.changesDropped)
            assertEquals(listOf("eggs"), titles(restored.editor.checklistNow))
            assertEquals(listOf("toggle" to "", "append" to "Milk 2L"), restored.editor.sent().map { it.getString("kind") to it.optString("title") })
        }
    }

    @Test fun removingARowThatIsGoneNeedsNoMessage() {
        val open = TaskEditor.open(model(checklist = rows("milk" to "milk", "eggs" to "eggs")), moreOpen = false)
        val restored = reopened(open.queued(rowEdit("remove", 0), null), model(checklist = rows("eggs" to "eggs")))

        assertEquals(false, restored.changesDropped)
        assertEquals(emptyList<PendingEdit>(), restored.editor.pending)
    }

    @Test fun aNewRowUnderARowThatIsGoneDoesNotBringTheRowBack() {
        val open = TaskEditor.open(model(checklist = rows("milk" to "milk", "eggs" to "eggs")), moreOpen = false)
        val fresh = model(checklist = rows("eggs" to "eggs"))
        val unchanged = reopened(open.queued(rowEdit("insertAfter", 0, "milk"), null), fresh)
        val renamed = reopened(open.queued(rowEdit("insertAfter", 0, "Milk 2L"), null), fresh)

        assertEquals(false to emptyList<PendingEdit>(), unchanged.changesDropped to unchanged.editor.pending)
        assertEquals(true to listOf("Milk 2L"), renamed.changesDropped to renamed.editor.sent().map { it.getString("title") })
    }

    @Test fun anOwedSaveCarriesTheTextOfARowThatIsGoneAsANewRow() {
        val edited = TaskEditor.open(model(checklist = rows("milk" to "milk", "tea" to "tea", "eggs" to "eggs")), moreOpen = false)
            .withChecklist(rows("milk" to "Milk 2L", "tea" to "tea", "eggs" to "Eggs x12").toString())
        val owed = JSONObject().put("checklist", edited.checklistSave).put("requestId", "request")
        val restored = reopened(edited, model(checklist = rows("eggs" to "eggs")), owed)
        val sent = JSONObject(restored.owedSave!!.getString("checklist"))
        val value = sent.getJSONArray("value")

        assertEquals(true, restored.changesDropped)
        assertEquals(true, restored.owedSave!!.getString("requestId").let { it.isNotEmpty() && it != "request" })
        assertEquals(listOf("Milk 2L", "tea", "Eggs x12"), titles(value.toString()))
        assertEquals(listOf(true, false, false), List(3) { value.getJSONObject(it).getString("id") !in setOf("milk", "tea", "eggs") })
        assertEquals(listOf("milk", "tea", "eggs"), sent.getJSONArray("base").let { base -> List(base.length()) { base.getJSONObject(it).getString("id") } })
        assertEquals(null, reopened(edited, model(checklist = rows("eggs" to "eggs"))).owedSave)
    }

    @Test fun anOwedSaveThatDidNotChangeKeepsItsRequest() {
        val open = TaskEditor.open(model(checklist = rows("milk" to "milk", "eggs" to "eggs")), moreOpen = false)
        val renamed = open.withChecklist(rows("milk" to "Milk 2L", "eggs" to "eggs").toString())
        val untouched = open.withChecklist(rows("milk" to "milk", "eggs" to "Eggs x12").toString())
        for ((editor, present) in listOf(renamed to rows("milk" to "milk"), untouched to rows("eggs" to "eggs"))) {
            val owed = JSONObject().put("checklist", editor.checklistSave).put("requestId", "request")
            assertEquals(owed.toString(), reopened(editor, model(checklist = present), owed).owedSave.toString())
        }
        val title = JSONObject().put("checklist", "").put("requestId", "request")
        assertEquals(title.toString(), reopened(open, model(), title).owedSave.toString())
    }

    @Test fun theValuesTheUserSawAreWrittenOncePerTaskNotPerLetter() {
        val drafts = EditorDrafts(folder.root)
        val open = TaskEditor.open(model(), moreOpen = false)
        fun seenFiles() = folder.root.listFiles()!!.filter { it.name.startsWith("seen-") }.map { it.name }
        drafts.keep(open)
        assertEquals(emptyList<String>(), seenFiles())

        drafts.keep(open.edit(mapOf("title" to "L")))
        val first = seenFiles()
        drafts.keep(open.edit(mapOf("title" to "Le")))
        assertEquals(1 to first, first.size to seenFiles())
        assertEquals(false, "Old note" in folder.root.resolve("editor-key.json").readText())
        assertEquals("Old note", EditorDrafts(folder.root).read("key")!!.getJSONObject("seen").getJSONObject("draft").getString("description"))

        drafts.keep(open.reloaded(model(title = "Synced")).edit(mapOf("description" to "Let")))
        assertEquals(1, seenFiles().size)
        assertEquals("Synced", EditorDrafts(folder.root).read("key")!!.getJSONObject("seen").getJSONObject("draft").getString("title"))

        EditorDrafts(folder.root).tidy("key", unopened)
        assertEquals(1, seenFiles().size)
    }

    private val unopened get() = folder.root.resolve("unopened")
    private fun storedNames() = folder.root.listFiles()!!.filter { it.isFile }.map { it.name }.toSet()

    @Test fun aStartThatNoLongerKnowsTheOpenTaskKeepsItsUnsavedText() {
        EditorDrafts(folder.root).keep(TaskEditor.open(model(), moreOpen = false).edit(mapOf("title" to "Typed")))
        val stored = storedNames()
        val start = EditorDrafts(folder.root)

        assertEquals(listOf("key"), start.unsaved())
        start.tidy(null, unopened)
        assertEquals(stored, storedNames())
        assertEquals("Typed", TaskEditor.restore(model(), start.read("key")!!).editor.text("title"))
    }

    @Test fun aTaskThatWasOnlyOpenIsNotOfferedAndLeavesNoFile() {
        EditorDrafts(folder.root).keep(TaskEditor.open(model(), moreOpen = false))
        val start = EditorDrafts(folder.root)

        assertEquals(emptyList<String>(), start.unsaved())
        start.tidy("key", unopened)
        assertEquals(setOf("editor-key.json"), storedNames())
        start.tidy(null, unopened)
        assertEquals(emptySet<String>(), storedNames())
    }

    @Test fun ofTwoUnsavedTasksTheNewestOpensAndTheOtherStays() {
        for ((key, age) in listOf("old" to 1_000L, "new" to 2_000L)) {
            val drafts = EditorDrafts(folder.root)
            val editor = TaskEditor.open(model(), moreOpen = false).edit(mapOf("title" to key))
            drafts.write(key, editor.state(), editor.model)
            drafts.file(key).setLastModified(age * 1_000)
        }
        val start = EditorDrafts(folder.root)
        assertEquals(listOf("new", "old"), start.unsaved())

        start.tidy("new", unopened)
        assertEquals("Old note", start.read("old")!!.getJSONObject("seen").getJSONObject("draft").getString("description"))
        start.delete("new")
        assertEquals(listOf("old"), EditorDrafts(folder.root).unsaved())
    }

    @Test fun aDamagedDraftIsMovedAndUnfinishedFilesGo() {
        folder.root.resolve("editor-key.json").writeText("{\"id\":")
        folder.root.resolve("editor-other.json.partial").writeText("{")
        folder.root.resolve("seen-left.json").writeText("{}")
        EditorDrafts(folder.root).tidy(null, unopened)

        assertEquals(emptySet<String>(), storedNames())
        assertEquals("{\"id\":", unopened.resolve("editor-key.json").readText())
    }

    private fun unsaved(editor: TaskEditor, pending: JSONObject? = null): Boolean {
        EditorDrafts(folder.root).keep(editor, pending)
        return hasUnsavedEdits(EditorDrafts(folder.root).read("key")!!)
    }

    @Test fun everyKindOfTypedTextCountsAsUnsaved() {
        val open = TaskEditor.open(model("@home", rows("milk" to "milk")), moreOpen = false)
        val typed = mapOf("a field" to open.edit(mapOf("description" to "Note")), "a token row" to open.typed("contexts", "@home, @work"),
            "the add row" to open.copy(checklistAdd = "Bread"), "a waiting edit" to open.queued(rowEdit("rename", 0, "Milk"), null),
            "a checklist row" to open.withChecklist(rows("milk" to "Milk").toString()), "the waiting question" to open.copy(waitingFor = "Sam"),
            "an attachment" to open.withAttachments(JSONArray().put(JSONObject().put("id", "a")).toString()))
        for ((name, editor) in typed) assertEquals(name, true, unsaved(editor))
        assertEquals("a row whose old value is not stored", true, unsaved(open.typed("contexts", "@home")))
        assertEquals("a save that did not finish", true, unsaved(open, JSONObject().put("requestId", "request")))

        val same = mapOf("nothing" to open, "an empty add row" to open.copy(checklistAdd = " "), "a list typed back" to open.withChecklist(rows("milk" to "milk").toString()),
            "a field typed back" to open.edit(mapOf("title" to "Task")), "More fields" to open.withMoreFields(true))
        for ((name, editor) in same) assertEquals(name, false, unsaved(editor))
    }

    @Test fun draftsOfOlderVersionsCountAsUnsaved() {
        for (name in listOf("v1.4.0-waiting", "v1.4.0-applied")) assertEquals(name, true, hasUnsavedEdits(storedDraft(name)))
        for (name in listOf("link", "menu", "complete")) assertEquals(name, true, hasUnsavedEdits(savedByMain(name)))
        assertEquals(listOf("Typed title", "Typed note", "Milk 2L", "Bread"),
            typedText(storedDraft("v1.4.0-waiting")).lines().filter { it in listOf("Typed title", "Typed note", "Milk 2L", "Bread") })
    }

    @Test fun textTypedOverAValueThatChangedAsksFirst() {
        val list = rows("milk" to "milk", "eggs" to "eggs")
        val open = TaskEditor.open(model("@home", list), moreOpen = false)
        val titled = open.edit(mapOf("title" to "Typed"))
        val asks = { editor: TaskEditor, fresh: EditorModel -> reopened(editor, fresh).asksFirst }

        assertEquals("the same task", false, asks(titled, model("@home", list)))
        assertEquals("another field changed", false, asks(titled, model("@home, @phone", list, assignedTo = "Sam", revision = "2")))
        assertEquals("the title changed", true, asks(titled, model("@home", list, title = "Synced", revision = "2")))
        assertEquals("this text was saved", false, asks(titled, model("@home", list, title = "Typed", revision = "2")))
        assertEquals("the person changed", true, asks(open.typed("assignedTo", "Alex"), model("@home", list, assignedTo = "Sam", revision = "2")))
        assertEquals("the same person", false, asks(open.typed("assignedTo", "Alex"), model("@home", list, assignedTo = "Alex", revision = "2")))
        assertEquals("contexts are joined", false, asks(open.typed("contexts", "@home, @work"), model("@home, @phone", list, revision = "2")))

        val renamed = open.withChecklist(rows("milk" to "Milk 2L", "eggs" to "eggs").toString())
        assertEquals("another row changed", false, asks(renamed, model("@home", rows("milk" to "milk", "eggs" to "Eggs x12"), revision = "2")))
        assertEquals("the same row changed", true, asks(renamed, model("@home", rows("milk" to "Oat milk", "eggs" to "eggs"), revision = "2")))
        val waiting = open.queued(JSONObject().put("type", "fields").put("patch", JSONObject().put("status", "done")).toString(), "status")
        assertEquals("an edit still waits", listOf(false, true), listOf("1", "2").map { asks(waiting, model("@home", list, revision = it)) })
    }

    @Test fun aSavedDraftOfAnOlderVersionAsksToo() {
        val draft = storedDraft("v1.4.0-applied")
        val typed = draft.getJSONObject("edited").getString("title")
        assertEquals(true, TaskEditor.restore(model("@home", title = "Synced"), draft).asksFirst)
        assertEquals(false, TaskEditor.restore(model("@home", title = draftValueOf(draft.getJSONObject("bases").getString("title"))), draft).asksFirst)
        assertEquals(false, TaskEditor.restore(model("@home", title = draftValueOf(typed)), draft).asksFirst)
    }

    private fun draftValueOf(literal: String) = org.json.JSONTokener(literal).nextValue() as String

    @Test fun theQuestionShowsWhatWasTyped() {
        val open = TaskEditor.open(model(checklist = rows("milk" to "milk")), moreOpen = false)
        val typed = open.edit(mapOf("description" to "New note")).withChecklist(rows("milk" to "milk", "tea" to "Tea").toString()).copy(checklistAdd = "Bread")
            .typed("assignedTo", "Alex").queued(rowEdit("rename", 0, "Milk 2L"), null)
        EditorDrafts(folder.root).keep(typed)
        assertEquals(listOf("Task", "New note", "Alex", "Tea", "Milk 2L", "Bread"), typedText(EditorDrafts(folder.root).read("key")!!).lines())
    }

    private fun storedDraft(name: String) = JSONObject(checkNotNull(javaClass.getResource("/task-draft-$name.json")).readText())

    @Test fun aDraftSavedBy140KeepsItsTextAndNeverRemovesASyncedContext() {
        val restored = TaskEditor.restore(model("@home, @phone", rows("bread" to "bread", "milk" to "milk", "eggs" to "eggs")), storedDraft("v1.4.0-waiting"))
        val settled = restored.editor.resolve("contexts", "@home, @work", "@home, @work").resolve("assignedTo", "Alex", "Alex")

        assertEquals(listOf("Typed title", "Typed note", "@home, @work", "Alex"), listOf("title", "description", "contexts", "assignedTo").map(settled::text))
        assertEquals("\"\"", settled.base["contexts"])
        assertEquals("Bread", settled.checklistAdd)
        assertEquals(true, restored.changesDropped)
        assertEquals(listOf("append" to "Milk 2L"), settled.sent().map { it.getString("kind") to it.getString("title") })
        assertEquals(listOf("bread", "milk", "eggs"), titles(settled.checklistNow))
    }

    @Test fun aChecklistSavedBy140FindsItsRowById() {
        val restored = TaskEditor.restore(model("@home", rows("bread" to "bread", "milk" to "milk", "eggs" to "eggs")), storedDraft("v1.4.0-applied"))

        assertEquals("Milk 1L", titles(restored.editor.checklistNow)[restored.editor.sent().single().getInt("index")])
        assertEquals("Milk 2L", restored.editor.sent().single().getString("text"))
        assertEquals(false, restored.changesDropped)
    }

    private fun savedByMain(name: String): JSONObject {
        for ((resource, file) in listOf("main-$name" to "editor-key.json", "main-seen" to "seen-main.json"))
            folder.root.resolve(file).writeText(storedDraft(resource).toString())
        return EditorDrafts(folder.root).read("key")!!
    }

    private val stepKeys = listOf("previewCompletionSeq", "followAfterSave", "afterSave")
    private fun JSONObject.stored(keys: Collection<String>) = keys.associateWith { get(it).toString() }

    @Test fun aDraftSavedByMainKeepsItsTextItsStepAndItsForm() {
        val steps = mapOf("link" to UserStep.Link("""{"kind":"project","id":"p1"}"""), "menu" to UserStep.Menu(SavedAction("promote", "Trip")),
            "complete" to UserStep.Menu(SavedAction("complete", null)))
        for ((name, step) in steps) {
            val saved = savedByMain(name)
            val restored = TaskEditor.restore(model(), saved)
            assertEquals("Typed title", restored.editor.text("title"))
            assertEquals("request-1", restored.owedSave!!.getString("requestId"))
            assertEquals(step, restored.chosen)
            val written = restored.editor.state(restored.chosen)
            val keys = written.keys().asSequence().toList()
            assertEquals(saved.stored(keys), written.stored(keys))
        }
    }

    @Test fun aDraftSavedBy140HasNoStepAndIsWrittenBackWithEmptyStepKeys() {
        val saved = storedDraft("v1.4.0-waiting")
        assertEquals(listOf(false, false), listOf("followAfterSave", "afterSave").map(saved::has))
        val restored = TaskEditor.restore(model(), saved)
        assertEquals(null, restored.chosen)
        val written = restored.editor.state(restored.chosen)
        assertEquals(listOf("null", "null", "null"), written.stored(stepKeys).values.toList())
    }
}
