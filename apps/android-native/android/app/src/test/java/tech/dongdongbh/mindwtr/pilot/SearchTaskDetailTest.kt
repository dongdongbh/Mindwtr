package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test

class SearchTaskDetailTest {
    @Test fun aTaskNamesItsProjectSoEqualTitlesCanBeToldApart() {
        assertEquals("Task • Home", searchTaskDetail("Task", "Home"))
        assertEquals("Task • Work", searchTaskDetail("Task", "Work"))
    }

    @Test fun aTaskWithoutAProjectShowsOnlyItsKind() {
        assertEquals("Task", searchTaskDetail("Task", null))
        assertEquals("Task", searchTaskDetail("Task", ""))
    }
}
