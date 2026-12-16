package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class ProjectDetailsOrderTest {

    @Test fun colorIsTheLastDetailsField() {
        assertEquals(listOf("details", "details-calendar-reference", "details-status", "details-scope", "details-sections", "details-area",
            "details-notes", "details-attachments", "details-dates", "details-color"),
            projectDetailsKeys(open = true, scope = true))
        assertEquals(listOf("details"), projectDetailsKeys(open = false, scope = false))
    }
}
