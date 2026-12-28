package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class RememberedGroupByTest {
    @Test fun referenceUsesRnsKey() = assertEquals("mindwtr:view:reference:groupBy:v1", REFERENCE_GROUP_BY_KEY)

    @Test fun inboxUsesTheSharedNativeKey() = assertEquals("mindwtr:view:inbox:groupBy:v1", INBOX_GROUP_BY_KEY)

    @Test fun everySavedChoiceComesBack() {
        for (saved in listOf("none", "context", "area", "project", "tag")) {
            assertEquals(saved, rememberedGroupBy(null, saved, REFERENCE_GROUP_BY_OPTIONS))
            assertEquals(saved, rememberedGroupBy(null, saved, INBOX_GROUP_BY_OPTIONS))
        }
    }

    @Test fun onlyTheInboxKeepsDueDate() {
        assertEquals("dueDate", rememberedGroupBy(null, "dueDate", INBOX_GROUP_BY_OPTIONS))
        assertNull(rememberedGroupBy(null, "dueDate", REFERENCE_GROUP_BY_OPTIONS))
        assertEquals("tag", rememberedGroupBy("dueDate", "tag", REFERENCE_GROUP_BY_OPTIONS))
    }

    @Test fun thisVisitsChoiceWins() = assertEquals("project", rememberedGroupBy("project", "tag", REFERENCE_GROUP_BY_OPTIONS))

    @Test fun nothingSavedOrAStaleChoiceMeansCoresDefault() {
        assertNull(rememberedGroupBy(null, null, REFERENCE_GROUP_BY_OPTIONS))
        assertNull(rememberedGroupBy(null, "status", REFERENCE_GROUP_BY_OPTIONS))
        assertNull(rememberedGroupBy(null, "", INBOX_GROUP_BY_OPTIONS))
    }
}
