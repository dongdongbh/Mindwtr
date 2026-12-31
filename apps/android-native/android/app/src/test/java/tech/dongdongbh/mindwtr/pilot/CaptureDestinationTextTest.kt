package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureDestinationTextTest {
    private fun destination(kind: String, label: String, newProject: String? = null) =
        JSONObject().put("value", JSONObject().put("kind", kind)).put("label", label).apply { newProject?.let { put("pendingProjectTitle", it) } }

    @Test fun withoutADestinationTheButtonOffersToAddOne() {
        val none = destination("none", "None")
        assertEquals("Destination", destinationText(none, "Destination"))
        assertEquals(Lucide.Plus, destinationIcon(none))
    }

    @Test fun aChosenDestinationKeepsItsName() {
        val project = destination("project", "Move house")
        assertEquals("Destination: Move house", destinationText(project, "Destination"))
        assertEquals(Lucide.Folder, destinationIcon(project))
        assertEquals("Destination: Work", destinationText(destination("area", "Work"), "Destination"))
    }

    @Test fun aNewProjectInTheTextCountsAsADestination() {
        val typed = destination("none", "Garden", newProject = "Garden")
        assertEquals("Destination: Garden", destinationText(typed, "Destination"))
        assertEquals(Lucide.Folder, destinationIcon(typed))
    }
}
