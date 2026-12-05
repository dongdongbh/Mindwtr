package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class ProjectMovesTest {
    @Test fun theListTakesCoreMovesPerProject() {
        val json = JSONObject("""{"version":1,"active":[],"deferred":[],"archived":[],
            "moves":{"s1":{"up":false,"down":true},"s2":{"up":true,"down":false},"a":{"up":false,"down":false}}}""")
        val view = ProjectsView.parse(json)
        assertEquals(mapOf("s1" to (false to true), "s2" to (true to false), "a" to (false to false)), view.moves)

        assertEquals(emptyMap<String, Pair<Boolean, Boolean>>(), ProjectsView.parse(JSONObject("""{"version":1,"active":[],"deferred":[],"archived":[]}""")).moves)
    }


    @Test fun theTagFilterChipsComeFromCoreTagInventory() {
        val view = ProjectsView.parse(JSONObject("""{"version":1,"active":[],"deferred":[],"archived":[],"tagFilter":"#work",
            "tagInventory":{"values":["#home","#work",""],"hasUntagged":true}}"""))
        assertEquals(listOf("#home", "#work", ""), view.tags)
        assertTrue(view.hasUntagged)

        val bare = ProjectsView.parse(JSONObject("""{"version":1,"active":[],"deferred":[],"archived":[]}"""))
        assertEquals(emptyList<String>(), bare.tags)
        assertFalse(bare.hasUntagged)
    }


    @Test fun aRowMenuFindsItsProjectAndTheGroupItMovesIn() {
        val json = JSONObject("""{"version":1,"deferred":[],"archived":[],"active":[{"areaId":"w","areaName":"Work","areaColor":null,"areaIcon":null,"projects":[
            {"id":"p1","title":"One","status":"active","statusLabel":"Active","isFocused":false,"focusDisabled":false,"activeTaskCount":0,"nextActionTitle":null,"focusedWithoutNextAction":false},
            {"id":"p2","title":"Two","status":"active","statusLabel":"Active","isFocused":false,"focusDisabled":false,"activeTaskCount":0,"nextActionTitle":null,"focusedWithoutNextAction":false}]}]}""")
        val (row, group) = ProjectsView.parse(json).row("p2")!!
        assertEquals("Two", row.title)
        assertEquals(listOf("p1", "p2"), group.projects.map { it.id })
        assertEquals(null, ProjectsView.parse(json).row("gone"))
    }
}
