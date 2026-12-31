package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SearchHelpPlaceTest {
    private fun answer(query: String, vararg projects: String) = SearchView(query, emptyList(),
        projects.map { SearchProject(it, it, emptyList()) }, emptyList(), 0, false, false, "${projects.size}", JSONObject(), JSONObject())

    @Test fun anEmptyFieldWithoutFiltersShowsTheHelp() {
        assertEquals(SearchHelpPlace.ABOVE_RESULTS, searchHelpPlace("", false, null))
        assertEquals(SearchHelpPlace.ABOVE_RESULTS, searchHelpPlace("", false, answer("milk")))
    }

    @Test fun resultsStandWithoutTheHelp() {
        assertNull(searchHelpPlace("milk", false, answer("milk", "Buy milk")))
        assertNull(searchHelpPlace("", true, answer("", "Buy milk")))
    }

    @Test fun aFinishedSearchThatFoundNothingShowsTheHelpUnderItsMessage() {
        assertEquals(SearchHelpPlace.UNDER_NOTHING_FOUND, searchHelpPlace("milk", false, answer("milk")))
        assertEquals(SearchHelpPlace.UNDER_NOTHING_FOUND, searchHelpPlace("", true, answer("")))
    }

    @Test fun aRunningSearchNeverShowsTheHelp() {
        assertNull(searchHelpPlace("milk", false, null))
        assertNull(searchHelpPlace("milk", false, answer("")))
        assertNull(searchHelpPlace("milk", false, answer("mil")))
    }
}
