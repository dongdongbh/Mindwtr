package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PersonPageTest {
    @Test fun thePlaceInTheListUnderAPersonPageIsKeptAndDroppedAfterwards() {
        assertEquals(setOf("Person", "Waiting"), screensToKeep("Person", MenuScreen.Person, "Waiting", false))
        assertEquals(setOf("search", "Person", "Settings"), screensToKeep("search", MenuScreen.Person, "Settings", false))
        assertEquals(setOf("Waiting"), screensToKeep("Waiting", MenuScreen.Waiting, "Waiting", false))
        assertEquals(setOf("tabs"), screensToKeep("tabs", null, "Waiting", false))
    }

    @Test fun aVisitFromProcessInboxStillKeepsItsPlace() {
        assertEquals(setOf("tabs", "processing"), screensToKeep("tabs", null, null, true))
        assertEquals(setOf("processing"), screensToKeep("processing", null, null, false))
    }

    @Test fun aTopicMovesBehindAnotherOrToTheTop() {
        assertEquals("b", topicMove("a", JSONObject().put("type", "task").put("id", "b")).getString("after"))
        assertTrue(topicMove("a", null).isNull("after"))
    }
}
