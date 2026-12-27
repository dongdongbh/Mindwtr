package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class RememberedGroupByTest {
    @Test fun referenceUsesRnsKey() = assertEquals("mindwtr:view:reference:groupBy:v1", REFERENCE_GROUP_BY_KEY)

    @Test fun inboxUsesTheSharedNativeKey() = assertEquals("mindwtr:view:inbox:groupBy:v1", INBOX_GROUP_BY_KEY)

    @Test fun everySavedChoiceComesBack() {
        for (saved in listOf("none", "dueDate", "context", "area", "project", "tag")) assertEquals(saved, rememberedGroupBy(null, saved))
    }

    @Test fun thisVisitsChoiceWins() = assertEquals("project", rememberedGroupBy("project", "tag"))

    @Test fun nothingSavedOrAStaleChoiceMeansCoresDefault() {
        assertNull(rememberedGroupBy(null, null))
        assertNull(rememberedGroupBy(null, "status"))
        assertNull(rememberedGroupBy(null, ""))
    }
}
