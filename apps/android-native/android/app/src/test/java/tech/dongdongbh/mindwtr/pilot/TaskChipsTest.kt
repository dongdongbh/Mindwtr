package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class TaskChipsTest {
    private val values = mapOf("timeEstimate" to "15min", "energyLevel" to "high", "priority" to "")

    @Test fun onlyFieldsWithAValueBecomeChipsInTimeEnergyPriorityOrder() {
        val present = listOf("priority", "energyLevel", "timeEstimate", "dueDate")
        assertEquals(listOf("timeEstimate", "energyLevel"), chippedFields(present, { values[it].orEmpty() }) { false })
        assertEquals(listOf("timeEstimate", "energyLevel", "priority"),
            chippedFields(present, { "x" }) { false })
        assertEquals(emptyList<String>(), chippedFields(present, { "" }) { false })
    }

    @Test fun aFieldTheLayoutLeavesOutOrThatKeepsItsRowIsNoChip() {
        assertEquals(listOf("energyLevel"), chippedFields(listOf("energyLevel"), { values[it].orEmpty() }) { false })
        assertEquals(listOf("energyLevel"), chippedFields(listOf("timeEstimate", "energyLevel"), { values[it].orEmpty() }) { it == "timeEstimate" })
    }

    @Test fun chipFieldsAreRowFieldsAndTokenFieldsAreNot() {
        for (field in CHIP_FIELDS) assertTrue(field in ROW_FIELDS)
        for (field in TOKEN_FIELDS) assertFalse(field in ROW_FIELDS)
        assertEquals(listOf("contexts", "tags"), TOKEN_FIELDS)
    }

    @Test fun selectedTokensComeFromCoreWhenItsAnswerMatchesTheTypedText() {
        val shown = EditorSuggestions("@home, @work", "@home, @work", emptyList(), emptyList(), draftTokens = listOf("@home", "@work"))
        assertEquals(listOf("@home", "@work"), selectedTokens("@home, @work", shown))
        assertEquals(listOf("@home", "@wo"), selectedTokens("@home, @wo", shown))
        assertEquals(listOf("@a", "@b"), selectedTokens(" @a ,, @b ", null))
        assertEquals(emptyList<String>(), selectedTokens("", null))
        assertEquals(emptyList<String>(), selectedTokens("", EditorSuggestions("", "", emptyList(), emptyList())))
    }

    @Test fun theSheetJoinsItsChipsAndTheTypedWordIntoOneDraftForCore() {
        assertEquals("@home, @work, @ph", joinTokens(listOf("@home", "@work"), "@ph"))
        assertEquals("@home", joinTokens(listOf("@home"), "  "))
        assertEquals("@ph", joinTokens(emptyList(), " @ph"))
        assertEquals("", joinTokens(emptyList(), ""))
    }

    @Test fun theChipsLeaveOutTheHalfTypedWord() {
        assertEquals(listOf("@home"), typedTokens("@wo", "@home, @wo", null))
        assertEquals(listOf("@home"), typedTokens("wo", "@home, wo", null))
        assertEquals(listOf("@home"), typedTokens("@home", "@home, @home", null))
        assertEquals(listOf("@home", "@work"), typedTokens("", "@home, @work", null))
        val shown = EditorSuggestions("@home, @work, ", "@home, @work", emptyList(), emptyList(), draftTokens = listOf("@home", "@work"))
        assertEquals(listOf("@home", "@work"), typedTokens("", "@home, @work, ", shown))
        assertEquals(listOf("\"a, b\""), typedTokens("@c", "\"a, b\", @c", null))
    }

    @Test fun aCommaInTheInputMakesTheTypedWordAChipAndClearsTheInput() {
        assertEquals("@home, @work" to "", typedEdit(listOf("@home"), "work,", '@'))
        assertEquals("@home, @work, ph" to "ph", typedEdit(listOf("@home"), "@work, ph", '@'))
        assertEquals("#idea" to "", typedEdit(emptyList(), "@idea,", '#'))
        assertEquals("@home" to "", typedEdit(listOf("@home"), "home,", '@'))
        assertEquals("@home" to "", typedEdit(listOf("@home"), " ,", '@'))
        assertEquals("@home, @wo" to "@wo", typedEdit(listOf("@home"), "@wo", '@'))
    }

    @Test fun chipsAndSuggestionsToggleWithoutTouchingTheTypedWord() {
        assertEquals(listOf("@home", "@work"), toggled(listOf("@home"), "@work"))
        assertEquals(listOf("@work"), toggled(listOf("@home", "@work"), "@home"))
        assertEquals(listOf("a", "\"b, c\"", "d"), tokenSegments("a, \"b, c\" ,, d "))
    }

    @Test fun theAddChipShowsItsNameOnlyWhenNoContextOrTagIsSelected() {
        assertTrue(addChipNamed(listOf(emptyList(), emptyList())))
        assertTrue(addChipNamed(emptyList()))
        assertFalse(addChipNamed(listOf(listOf("@home"), emptyList())))
        assertFalse(addChipNamed(listOf(emptyList(), listOf("#idea"))))
    }

    @Test fun anEmptyInputShowsNoMatchesForTheLastChip() {
        val shown = EditorSuggestions("@a, @home", "@a, @home", listOf("@homework" to "@a, @homework"), emptyList())
        assertEquals(emptyList<Pair<String, String>>(), typedMatches("", shown))
        assertEquals(emptyList<Pair<String, String>>(), typedMatches("  ", shown))
        assertEquals(listOf("@homework" to "@a, @homework"), typedMatches("home", shown))
        assertEquals(emptyList<Pair<String, String>>(), typedMatches("home", null))
    }

    @Test fun setSchedulingFieldsAreChipsInOneOrder() {
        val shown = mapOf("startTime" to RowValue("Dec 20", "value"), "dueDate" to RowValue("Dec 23", "danger"),
            "reviewAt" to RowValue("Not set", "placeholder"), "recurrence" to RowValue("Weekly", "value"))
        assertEquals(listOf("startTime", "dueDate", "recurrence"),
            scheduledFields(listOf("recurrence", "reviewAt", "dueDate", "status", "startTime")) { shown.getValue(it) })
        assertEquals(emptyList<String>(), scheduledFields(listOf("reviewAt")) { shown.getValue(it) })
        assertEquals(SCHEDULE_FIELDS - "recurrence", DATE_CHIP_LABELS.keys.toList())
    }

    @Test fun thePlusOpensTheSchedulingSheetClosedAndAChipOpensItsOwnRow() {
        assertEquals(null, scheduleOpenField(schedulePicker(null)))
        for (id in SCHEDULE_FIELDS) assertEquals(id, scheduleOpenField(schedulePicker(id)))
        assertEquals(null, scheduleOpenField(schedulePicker("priority")))
        assertEquals(schedulePicker("recurrence"), pickerAfterMonthlyCustom(schedulePicker("recurrence")))
    }

    @Test fun aDateChipPutsTheDateWhereTheTranslationWantsIt() {
        assertEquals("Due Dec 23", dateChipText("Due {{date}}", "Dec 23"))
        assertEquals("देय: Dec 23", dateChipText("देय: {{date}}", "Dec 23"))
        assertEquals("12월 23일 마감", dateChipText("{{date}} 마감", "12월 23일"))
    }

    @Test fun aDateChipShowsAndSpeaksCoresShortDateWhileItsSheetRowKeepsTheFullOne() {
        val due = RowValue("12/21/2026", "danger", "Yesterday")
        assertEquals("Yesterday", chipValue(due).text)
        assertEquals("Due Date, Yesterday, Overdue", rowSemantics("Due Date", chipValue(due), "Overdue"))
        assertEquals("Due Date, 12/21/2026, Overdue", rowSemantics("Due Date", due, "Overdue"))
        assertEquals("Weekly", chipValue(RowValue("Weekly", "value")).text)
    }
}
