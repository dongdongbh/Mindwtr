package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test


class ProjectOpenTasksTest {
    private fun row(id: String, count: Int, status: String = "active") =
        """{"id":"$id","title":"$id","status":"$status","statusLabel":"","isFocused":false,"focusDisabled":false,"activeTaskCount":$count,"nextActionTitle":null,"focusedWithoutNextAction":false}"""

    private val view = ProjectsView.parse(JSONObject("""{"version":1,
        "active":[{"areaId":null,"areaName":null,"areaColor":null,"areaIcon":null,"projects":[${row("p1", 2)},${row("p2", 0)}]},
                  {"areaId":"a","areaName":"A","areaColor":null,"areaIcon":null,"projects":[${row("p3", 1)}]}],
        "deferred":[{"areaId":null,"areaName":null,"areaColor":null,"areaIcon":null,"projects":[${row("s1", 4, "someday")}]}],
        "archived":[]}"""))

    @Test fun onlyActiveProjectsWithOpenTasksExpand() {
        assertEquals(setOf("p1", "p3"), view.expandableIds)
    }

    @Test fun theOpenTasksKeepCoreOrderPerProject() {
        val read = view.withOpenTasks(JSONObject("""{"version":1,"projects":{"p1":[{"id":"t2","title":"Second"},{"id":"t1","title":"First"}],"p3":[]}}"""))
        assertEquals(listOf(ProjectOpenTask("t2", "Second"), ProjectOpenTask("t1", "First")), read.openTasks["p1"])
        assertEquals(emptyList<ProjectOpenTask>(), read.openTasks["p3"])
        assertEquals(emptyMap<String, List<ProjectOpenTask>>(), view.openTasks)
    }
}
