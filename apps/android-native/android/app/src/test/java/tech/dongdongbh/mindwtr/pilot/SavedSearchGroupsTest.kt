package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test


class SavedSearchGroupsTest {
    private fun items(vararg ids: String) = ids.map { MenuItem(JSONObject().put("id", it), null) }
    private fun group(id: String, count: Int) = JSONObject().put("id", id).put("title", id).put("count", count)
    private fun keys(groups: List<JSONObject>, items: List<MenuItem>) = savedSearchEntries(groups, items).map { it.key }

    @Test fun withoutGroupsTheRowsStandAlone() {
        assertEquals(listOf("task:a", "task:b"), keys(emptyList(), items("a", "b")))
    }

    @Test fun eachHeadingStandsAboveItsOwnRows() {
        assertEquals(listOf("section:today", "today:task:a", "section:none", "none:task:b", "none:task:c"),
            keys(listOf(group("today", 1), group("none", 2)), items("a", "b", "c")))
    }

    @Test fun aTaskInTwoGroupsHasTwoKeys() {
        val keys = keys(listOf(group("@home", 1), group("@work", 1)), items("a", "a"))
        assertEquals(keys, keys.distinct())
    }

    @Test fun aHeadingWaitsForThePageThatHoldsItsFirstRow() {
        val groups = listOf(group("today", 2), group("tomorrow", 2), group("none", 1))
        assertEquals(listOf("section:today", "today:task:a", "today:task:b"), keys(groups, items("a", "b")))
        assertEquals(listOf("section:today", "today:task:a", "today:task:b", "section:tomorrow", "tomorrow:task:c"), keys(groups, items("a", "b", "c")))
    }
}
