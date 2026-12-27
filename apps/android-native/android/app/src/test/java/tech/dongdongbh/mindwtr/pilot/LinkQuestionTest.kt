package tech.dongdongbh.mindwtr.pilot

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkQuestionTest {
    private var stored = emptySet<String>()
    private val trusted = TrustedLinkTypes({ stored }, { stored = it })
    private val opened = mutableListOf<String>()
    private val answers = mutableListOf<String>()
    private val open = { link: LinkQuestion -> opened.add(link.href) }

    private fun link(href: String, type: String = "things") = LinkQuestion(href, type) { answers.add(it) }

    @After fun closeQuestion() = answerLinkQuestion(LinkAnswer.Cancel, trusted, open)

    @Test fun anUnknownTypeOpensOnlyAfterTheAnswer() {
        askBeforeOpening(link("things:///a"), trusted, open)
        assertEquals(emptyList<String>(), opened)
        assertEquals("things:///a", linkQuestion?.href)
        answerLinkQuestion(LinkAnswer.Open, trusted, open)
        assertEquals(listOf("things:///a"), opened)
        assertEquals(listOf("opened"), answers)
        assertEquals(emptySet<String>(), stored)
        assertNull(linkQuestion)
    }

    @Test fun cancelOpensNothing() {
        askBeforeOpening(link("things:///a"), trusted, open)
        answerLinkQuestion(LinkAnswer.Cancel, trusted, open)
        assertEquals(emptyList<String>(), opened)
        assertEquals(listOf("cancelled"), answers)
    }

    @Test fun aSecondTapKeepsTheFirstQuestion() {
        askBeforeOpening(link("things:///a"), trusted, open)
        askBeforeOpening(link("zotero://b", "zotero"), trusted, open)
        answerLinkQuestion(LinkAnswer.Open, trusted, open)
        answerLinkQuestion(LinkAnswer.Open, trusted, open)
        assertEquals(listOf("things:///a"), opened)
    }

    @Test fun aForgottenQuestionOpensNothingAndTheLinkAsksAgainAtTheNextTap() {
        askBeforeOpening(link("things:///a"), trusted, open)
        forgetLinkQuestion()
        assertNull(linkQuestion)
        answerLinkQuestion(LinkAnswer.Open, trusted, open)
        assertEquals(emptyList<String>(), opened)
        assertEquals(emptyList<String>(), answers)
        askBeforeOpening(link("things:///a"), trusted, open)
        assertEquals("things:///a", linkQuestion?.href)
    }

    @Test fun alwaysCountsForOneTypeUntilReset() {
        askBeforeOpening(link("things:///a"), trusted, open)
        answerLinkQuestion(LinkAnswer.Always, trusted, open)
        askBeforeOpening(link("things:///b"), trusted, open)
        assertEquals(listOf("things:///a", "things:///b"), opened)
        askBeforeOpening(link("zotero://c", "zotero"), trusted, open)
        assertEquals("zotero://c", linkQuestion?.href)
        answerLinkQuestion(LinkAnswer.Cancel, trusted, open)
        trusted.reset()
        askBeforeOpening(link("things:///d"), trusted, open)
        assertEquals("things:///d", linkQuestion?.href)
        assertEquals(listOf("things:///a", "things:///b"), opened)
    }
}
