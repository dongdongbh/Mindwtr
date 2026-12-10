package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class ProjectColorValueTest {
    private fun options(projectId: String, colorOverride: String?) =
        JSONObject().put("project", JSONObject().put("id", projectId)).put("colorOverride", colorOverride ?: JSONObject.NULL)

    @Test fun aProjectWithNoColorReadsUseAreaColorLikeRn() {
        assertEquals("Use Area color", projectColorValue(options("p1", null), "p1", "Use Area color"))
    }

    @Test fun aProjectWithItsOwnColorReadsThatColor() {
        assertEquals("#3B82F6", projectColorValue(options("p1", "#3B82F6"), "p1", "Use Area color"))
    }

    @Test fun optionsNotYetReadOrForAnotherProjectShowNothing() {
        assertNull(projectColorValue(null, "p1", "Use Area color"))
        assertNull(projectColorValue(options("p2", "#3B82F6"), "p1", "Use Area color"))
    }
}
