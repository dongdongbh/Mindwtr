package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class EditorRowsTest {
    private val allElevenKeys = listOf(
        "status",
        "destination",
        "section",
        "startTime",
        "dueDate",
        "reviewAt",
        "recurrence",
        "priority",
        "energyLevel",
        "timeEstimate",
        "assignedTo",
    )

    @Test fun readRowValuesParsesAllElevenKeysAndTones() {
        val raw = JSONObject()
            .put("status", JSONObject().put("text", "Waiting").put("tone", "value"))
            .put("destination", JSONObject().put("text", "Inbox Project").put("tone", "value"))
            .put("section", JSONObject().put("text", "No section").put("tone", "placeholder"))
            .put("startTime", JSONObject().put("text", "Not set").put("tone", "placeholder"))
            .put("dueDate", JSONObject().put("text", "01/02/2020").put("tone", "danger").put("chipText", "Jan 2, 2020"))
            .put("reviewAt", JSONObject().put("text", "Not set").put("tone", "placeholder"))
            .put("recurrence", JSONObject().put("text", "Weekly").put("tone", "value"))
            .put("priority", JSONObject().put("text", "High").put("tone", "value"))
            .put("energyLevel", JSONObject().put("text", "None").put("tone", "placeholder"))
            .put("timeEstimate", JSONObject().put("text", "15m").put("tone", "value"))
            .put("assignedTo", JSONObject().put("text", "None").put("tone", "placeholder"))

        val parsed = readRowValues(raw)
        assertEquals(allElevenKeys.toSet(), parsed.keys)
        assertEquals(RowValue("Waiting", "value"), parsed["status"])
        assertEquals(RowValue("01/02/2020", "danger", "Jan 2, 2020"), parsed["dueDate"])
        assertEquals(RowValue("None", "placeholder"), parsed["energyLevel"])
        assertEquals(RowValue("No section", "placeholder"), parsed["section"])
    }

    @Test fun readRowValuesIsLenientForNullMissingBadEntriesAndUnknownTones() {
        assertEquals(emptyMap<String, RowValue>(), readRowValues(null))

        val raw = JSONObject()
            .put("status", JSONObject().put("text", "Next").put("tone", "weird"))
            .put("priority", "not-an-object")
            .put("energyLevel", JSONObject().put("tone", "placeholder"))
            .put("dueDate", JSONObject().put("text", "Tomorrow"))

        val parsed = readRowValues(raw)
        assertEquals(RowValue("Next", "value"), parsed["status"])
        assertEquals(RowValue("Tomorrow", "value"), parsed["dueDate"])
        assertNull(parsed["priority"])
        assertNull(parsed["energyLevel"])
        assertNull(parsed["assignedTo"])
    }

    @Test fun rowFieldsAndInteractionMappingCoverMenusPickersAndSheets() {
        for (field in allElevenKeys) {
            assertTrue(field in ROW_FIELDS)
        }
        assertTrue("project" in ROW_FIELDS)
        assertTrue("area" in ROW_FIELDS)
        assertFalse("description" in ROW_FIELDS)
        assertFalse("contexts" in ROW_FIELDS)
        assertFalse("tags" in ROW_FIELDS)
        assertFalse("location" in ROW_FIELDS)
        assertFalse("checklist" in ROW_FIELDS)
        assertFalse("attachments" in ROW_FIELDS)

        assertEquals(RowOpen.MENU, rowOpens("status"))
        assertEquals(RowOpen.MENU, rowOpens("priority"))
        assertEquals(RowOpen.MENU, rowOpens("energyLevel"))
        assertEquals(RowOpen.MENU, rowOpens("timeEstimate"))
        assertEquals(RowOpen.PICKER, rowOpens("project"))
        assertEquals(RowOpen.PICKER, rowOpens("area"))
        assertEquals(RowOpen.PICKER, rowOpens("destination"))
        assertEquals(RowOpen.PICKER, rowOpens("section"))
        assertEquals(RowOpen.SHEET, rowOpens("startTime"))
        assertEquals(RowOpen.SHEET, rowOpens("dueDate"))
        assertEquals(RowOpen.SHEET, rowOpens("reviewAt"))
        assertEquals(RowOpen.SHEET, rowOpens("recurrence"))
        assertEquals(RowOpen.SHEET, rowOpens("assignedTo"))
    }

    @Test fun rowGroupsPreserveOrderAndSplitAroundNonRowFields() {
        val fields = listOf("description", "status", "project", "dueDate", "contexts", "priority", "energyLevel", "tags", "assignedTo")
        val grouped = rowGroups(fields) { it in ROW_FIELDS }
        assertEquals(
            listOf(
                false to listOf("description"),
                true to listOf("status", "project", "dueDate"),
                false to listOf("contexts"),
                true to listOf("priority", "energyLevel"),
                false to listOf("tags"),
                true to listOf("assignedTo"),
            ),
            grouped,
        )
    }

    @Test fun rowSemanticsIncludesOverdueOnlyForDangerTone() {
        assertEquals("Status, Next", rowSemantics("Status", RowValue("Next", "value"), "Overdue"))
        assertEquals("Status: Inbox", statusRowSemantics("Status", RowValue("Inbox", "value")))
        assertEquals("Energy, None", rowSemantics("Energy", RowValue("None", "placeholder"), "Overdue"))
        assertEquals("Due, Jan 2, 2020, Overdue", rowSemantics("Due", RowValue("Jan 2, 2020", "danger"), "Overdue"))
        assertEquals("Due, Jan 2, 2020", rowSemantics("Due", RowValue("Jan 2, 2020", "danger"), ""))
    }

    @Test fun theHeaderOwnsStatusAndTheDestinationSoTheCardAndMoreFieldsNeverListThem() {
        val statusLast = listOf("description", "dueDate", "project", "section", "priority", "checklist", "status")
        assertEquals(listOf("description", "dueDate", "section", "priority", "checklist"), statusLast.filter { cardShowsField(it, hasProject = true) })
        assertEquals(listOf("description", "dueDate", "priority", "checklist"), statusLast.filter { cardShowsField(it, hasProject = false) })
        assertFalse(cardShowsField("area", hasProject = false))
    }

    @Test fun theCircleSlotIsHeldForOpenStatusesOnlyWhileTheStatusFieldShows() {
        val fields = listOf("status", "project", "dueDate")
        assertTrue(listOf("inbox", "next", "waiting", "someday").all { completionSlotReserved(fields, it) })
        assertFalse(listOf("done", "archived", "reference").any { completionSlotReserved(fields, it) })
        assertFalse(completionSlotReserved(listOf("project", "dueDate"), "next"))
    }

    @Test fun rowStacksAtLargeFontScaleAndCapsTabletWidth() {
        assertFalse(rowStacks(1.0f))
        assertFalse(rowStacks(1.59f))
        assertTrue(rowStacks(1.6f))
        assertTrue(rowStacks(2.0f))
        assertEquals(480, ROW_MAX_WIDTH_DP)
    }
}
