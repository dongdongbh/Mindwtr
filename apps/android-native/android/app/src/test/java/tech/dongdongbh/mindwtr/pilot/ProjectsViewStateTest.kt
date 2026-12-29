package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProjectsViewStateTest {
    private val closedByAnOlderVersion = """{"collapsedAreas":{"home":true,"no-area":true,"work":false},"showDeferredProjects":true,"showArchivedProjects":false}"""

    @Test fun aListSavedByAnOlderVersionClosesItsAreasInEveryGroup() {
        val view = ProjectsViewState.parse(closedByAnOlderVersion)
        for (bucket in listOf("active", "deferred", "archived")) assertEquals(bucket, setOf("home", "no-area"), view.collapsedAreas[bucket])
        assertTrue(view.showDeferred)
    }

    @Test fun openingAnAreaInOneGroupLeavesTheOtherGroupsAlone() {
        val view = ProjectsViewState.parse(closedByAnOlderVersion).toggledArea("deferred", "home")
        assertEquals(setOf("home", "no-area"), view.collapsedAreas["active"])
        assertEquals(setOf("no-area"), view.collapsedAreas["deferred"])
        assertEquals(setOf("home", "no-area"), view.collapsedAreas["archived"])
        assertEquals(view, ProjectsViewState.parse(view.raw))
    }

    @Test fun anEmptyGroupStaysEmptyAndOlderVersionsStillReadTheActiveGroup() {
        val view = ProjectsViewState.parse(null).toggledArea("active", "home")
        assertEquals(emptySet<String>(), ProjectsViewState.parse(view.raw).collapsedAreas["deferred"])
        assertEquals("""{"home":true}""", JSONObject(view.raw).getJSONObject("collapsedAreas").toString())
    }

    @Test fun aBrokenRecordIsTheDefault() {
        for (raw in listOf(null, "", "{", "[]", """{"collapsedAreas":[1],"collapsedDeferredAreas":"x"}""")) assertEquals(raw.toString(), ProjectsViewState.parse(null), ProjectsViewState.parse(raw))
    }
}
