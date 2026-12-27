package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class ProjectDetailsTest {

    @Test fun writesWaitInOrderAndNoneIsDropped() {
        var busy = true
        val started = mutableListOf<String>()
        val finish = mutableListOf<() -> Unit>()
        val queue = WriteQueue<String> { item, done -> if (busy) false else { started += item; finish += done; true } }
        queue.add("title")
        queue.add("notes")
        assertEquals(emptyList<String>(), started)
        assertTrue(queue.waiting)
        busy = false
        queue.pump()
        assertEquals(listOf("title"), started)

        queue.pump()
        assertEquals(listOf("title"), started)
        finish.removeAt(0)()
        assertEquals(listOf("title", "notes"), started)
        finish.removeAt(0)()
        assertFalse(queue.waiting)
    }


    @Test fun leavingStoresTheTypedTitleAndNotes() {
        assertEquals(listOf("projectRename" to "New", "projectNotes" to "Typed notes"),
            editsOnLeave(title = "  New  ", storedTitle = "Old", notes = "Typed notes", storedNotes = "Old notes"))

        assertEquals(emptyList<Pair<String, String>>(), editsOnLeave(title = "   ", storedTitle = "Old", notes = "Old notes", storedNotes = "Old notes"))
        assertEquals(emptyList<Pair<String, String>>(), editsOnLeave(title = "Old ", storedTitle = "Old", notes = null, storedNotes = "Old notes"))
        assertEquals(emptyList<Pair<String, String>>(), editsOnLeave(title = null, storedTitle = "Old", notes = null, storedNotes = null))

        assertEquals(listOf("projectNotes" to ""), editsOnLeave(title = null, storedTitle = "Old", notes = "", storedNotes = "Old notes"))
    }


    @Test fun aCommitStoresOnlyATypedRename() {

        assertEquals(null, titleToStore(typed = null, stored = "  Padded title  "))
        assertEquals(null, titleToStore(typed = "  Padded title  ", stored = "  Padded title  "))
        assertEquals(null, titleToStore(typed = "Padded title", stored = "  Padded title  "))
        assertEquals(null, titleToStore(typed = "   ", stored = "Old"))
        assertEquals("New", titleToStore(typed = " New ", stored = "  Padded title  "))
    }


    @Test fun textAlreadySentIsNotSentAgainOverANewerNote() {
        val sent = SentText()
        assertEquals(true, sent.settles("Old note", "Old note", "Old note"))
        assertEquals(false, sent.settles("Typed", "Old note", "Old note"))
        assertEquals(false, sent.settles(null, "Old note", "Old note"))

        assertEquals("text typed and taken back gives way to another device's note", true, sent.settles("Old note", "Newer note", "Old note"))
        assertEquals(emptyList<Pair<String, String>>(), editsOnLeave(null, "Title", notes = "Old note", storedNotes = titleBase(sent.text, "Old note", "Newer note")))

        sent.send("Typed", stored = "Old note")
        assertEquals(emptyList<Pair<String, String>>(), editsOnLeave(null, "Title", notes = "Typed", storedNotes = sent.text ?: "Newer note"))
        assertEquals("the save is not done yet", false, sent.settles("Typed", "Old note", "Old note"))
        assertEquals("the save is not done yet", false, sent.settles("Typed", "Newer note", "Old note"))
        sent.landed("Typed")
        assertEquals("the stored note is not read again yet", false, sent.settles("Typed", "Old note", "Old note"))
        assertEquals("the save shows", true, sent.settles("Typed", "Typed", "Old note"))
        assertEquals("another device's newer note shows", true, sent.settles("Typed", "Newer note", "Old note"))
        assertEquals("text typed after the save stays", false, sent.settles("Typed more", "Newer note", "Old note"))
    }

    @Test fun onlyTheLastSentTextCounts() {
        val sent = SentText().apply { send("First", "Old note"); send("Second", "Old note") }
        sent.landed("First")
        assertEquals(false, sent.settles("Second", "First", "Old note"))
        assertEquals("going back to the stored text is a change until the sent text is gone", false, sent.settles("Old note", "Old note", "Old note"))
        sent.refused("First")
        assertEquals("Second", sent.text)
        sent.refused("Second")
        assertEquals("a refused text can be sent again", null, sent.text)
    }

    @Test fun aCommitComparesWithTheTitleAtOpenOrLastSent() {

        assertEquals(null, titleToStore(typed = "Old ", stored = titleBase(sent = null, opened = "Old", stored = "Remote")))

        assertEquals(null, titleToStore(typed = "New", stored = titleBase(sent = "New", opened = "Old", stored = "Old")))
        assertEquals("Newer", titleToStore(typed = "Newer", stored = titleBase(sent = "New", opened = "Old", stored = "Old")))

        assertEquals("New", titleToStore(typed = "New", stored = titleBase(sent = null, opened = null, stored = "Old")))
    }


    @Test fun lateOrClosedRepliesNeverApply() {
        val guard = ReplyGuard()
        val older = guard.ticket("notes")
        val newer = guard.ticket("notes")
        assertFalse(guard.current(older))
        assertTrue(guard.current(newer))

        val picker = guard.ticket("picker")
        assertTrue(guard.current(newer))

        guard.close()
        assertFalse(guard.current(picker))
        assertFalse(guard.current(newer))
        assertTrue(guard.current(guard.ticket("picker")))
    }


    @Test fun anEditCarriesItsRequestProjectKindAndValue() {
        val edit = projectEdit("r-1", "p", "date", org.json.JSONObject().put("field", "reviewAt").put("value", "2026-11-20").put("opened", "2026-10-04T21:23:37.456Z"))
        assertEquals(setOf("requestId", "projectId", "kind", "field", "value", "opened"), edit.keys().asSequence().toSet())
        assertEquals("date", edit.getString("kind"))
        assertEquals("2026-11-20", edit.getString("value"))
    }


    @Test fun aFlowModeTapStoresExactlyThatModeAndTheShownModeSendsNothing() {
        assertEquals(listOf("parallel", "sequential", "perSection"), PROJECT_FLOW_MODES.map { it.first })
        assertEquals(listOf("projects.parallel", "projects.sequential", "projects.perSection"), PROJECT_FLOW_MODES.map { it.second })
        assertEquals(null, flowModeEdit(shown = "perSection", picked = "perSection"))
        for (picked in listOf("parallel", "sequential")) assertEquals(picked, flowModeEdit(shown = "perSection", picked = picked)?.getString("mode"))
        assertEquals("perSection", flowModeEdit(shown = "sequential", picked = "perSection")?.getString("mode"))
    }

    @Test fun theRepeatRowSavesCountAndUnitLikeRn() {
        val stored = org.json.JSONObject().put("count", org.json.JSONObject.NULL).put("unit", org.json.JSONObject.NULL)
        assertEquals("" to "month", savedRepeat(stored))
        assertEquals("2" to "week", savedRepeat(org.json.JSONObject().put("count", 2).put("unit", "week")))

        val save = projectEdit("r-2", "p", "repeat", projectRepeatEdit(" 2 ", "week", 1200)!!)
        assertEquals(setOf("requestId", "projectId", "kind", "count", "unit"), save.keys().asSequence().toSet())
        assertEquals("repeat", save.getString("kind"))
        assertEquals(2, save.getInt("count"))
        assertEquals("week", save.getString("unit"))

        val off = projectRepeatEdit("  ", "week", 1200)!!
        assertTrue(off.isNull("count") && off.isNull("unit"))
        for (typed in listOf("0", "1201", "1.5", "-2", "two", "\u0662", "99999999999")) assertEquals(null, projectRepeatEdit(typed, "day", 1200))

        assertFalse(projectRepeatDirty("", "week", "" to "month"))
        assertTrue(projectRepeatDirty("3", "month", "" to "month"))
        assertTrue(projectRepeatDirty("2", "day", "2" to "week"))
        assertFalse(projectRepeatDirty(" 2 ", "week", "2" to "week"))
        assertTrue(projectRepeatDirty("", "week", "2" to "week"))
    }

    @Test fun aCalendarRefreshCutOffByAProjectEditRerunsOnce() {
        assertTrue(rerunsCalendarFeed("STALE_REVISION: Project or calendars changed while loading", null, retried = false))
        assertFalse(rerunsCalendarFeed("STALE_REVISION: Project or calendars changed while loading", null, retried = true))
        assertFalse(rerunsCalendarFeed("STALE_REVISION: Project or calendars changed while loading", "kick", retried = false))
        assertFalse(rerunsCalendarFeed("SAVE_FAILED: disk", null, retried = false))
        assertFalse(rerunsCalendarFeed(null, null, retried = false))
    }
}
