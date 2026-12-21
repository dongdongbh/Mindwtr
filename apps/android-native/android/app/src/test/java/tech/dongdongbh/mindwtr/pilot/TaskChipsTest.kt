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

    @Test fun removingATokenKeepsTheOthersInOrder() {
        assertEquals("@home, @phone", withoutToken(listOf("@home", "@work", "@phone"), "@work"))
        assertEquals("", withoutToken(listOf("#urgent"), "#urgent"))
        assertEquals("#a, #b", withoutToken(listOf("#a", "#b"), "#missing"))
    }
}
