package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test


class AdaptiveWindowTest {
    private fun hinge(left: Float, top: Float, right: Float, bottom: Float, vertical: Boolean, separating: Boolean = true, full: Boolean = true) =
        FoldFeature(left, top, right, bottom, vertical, separating, full)

    private fun snapshot(width: Float, height: Float, vararg features: FoldFeature) = WindowSnapshot(width, height, features.toList())

    @Test fun phonesAndNarrowFoldsStayCompact() {
        assertFalse(resolveAdaptiveWindow(390f, 844f).isExpanded)
        assertFalse(resolveAdaptiveWindow(599f, 841f).isExpanded)
        assertFalse(resolveAdaptiveWindow(900f, 470f).isExpanded)
    }

    @Test fun aWideWindowGetsAnRailOf88OnTheStartEdge() {
        val layout = resolveAdaptiveWindow(841f, 674f, snapshot = snapshot(841f, 674f))
        assertTrue(layout.isExpanded)
        assertEquals(88f, layout.navigationWidth)
        assertFalse(layout.railOnRight)
        assertTrue(resolveAdaptiveWindow(900f, 674f, rtl = true).railOnRight)
        assertFalse(resolveAdaptiveWindow(599f, 674f).isExpanded)
    }

    @Test fun aLargeFontNeedsMoreContentWidthAndAWiderRail() {
        assertNull(resolveAdaptiveWindow(967f, 674f, fontScale = 1.35f).listAndDetail)
        val wide = resolveAdaptiveWindow(968f, 674f, fontScale = 1.35f)
        assertNotNull(wide.listAndDetail)
        assertEquals(104f, wide.navigationWidth)
        assertNotNull(resolveAdaptiveWindow(968f, 674f, fontScale = 2f).listAndDetail)
    }

    @Test fun aFlatNonSeparatingCreaseIsIgnored() {
        val layout = resolveAdaptiveWindow(900f, 674f, snapshot = snapshot(900f, 674f, hinge(449f, 0f, 451f, 674f, vertical = true, separating = false, full = false)))
        assertNull(layout.activeFeature)
        assertEquals(WindowFrame(0f, 0f, 900f, 674f), layout.foregroundFrame)
    }

    @Test fun aVerticalHingeSplitsTheForegroundAndTheRailActions() {
        val layout = resolveAdaptiveWindow(900f, 674f, snapshot = snapshot(900f, 674f, hinge(446f, 0f, 454f, 674f, vertical = true)))
        assertEquals(454f + ADAPTIVE_HINGE_ACTION_GAP, layout.foregroundFrame.x)
        assertEquals(900f - 454f - ADAPTIVE_HINGE_ACTION_GAP, layout.foregroundFrame.width)
        assertEquals(WindowFrame(0f, 0f, 438f, 674f), layout.navigationActionFrame)
    }

    @Test fun compactBottomBarMovesOffAVerticalHinge() {
        val layout = resolveAdaptiveWindow(590f, 841f, snapshot = snapshot(590f, 841f, hinge(291f, 0f, 299f, 841f, vertical = true)))
        assertFalse(layout.isExpanded)
        assertTrue(layout.foregroundFrame.x + layout.foregroundFrame.width / 2 > 299f + ADAPTIVE_HINGE_ACTION_GAP)
        assertEquals(layout.foregroundFrame, layout.navigationActionFrame)
    }

    @Test fun aHorizontalHingeKeepsTheForegroundAbove() {
        val layout = resolveAdaptiveWindow(590f, 841f, snapshot = snapshot(590f, 841f, hinge(0f, 418f, 590f, 423f, vertical = false)))
        assertFalse(layout.isExpanded)
        assertEquals(WindowFrame(0f, 0f, 590f, 418f - ADAPTIVE_HINGE_ACTION_GAP), layout.foregroundFrame)
        assertEquals(WindowFrame(0f, 423f + ADAPTIVE_HINGE_ACTION_GAP, 590f, 841f - 423f - ADAPTIVE_HINGE_ACTION_GAP), layout.navigationActionFrame)
    }

    @Test fun aCenteredTabletopFoldStaysCompact() {
        val layout = resolveAdaptiveWindow(841f, 674f, snapshot = snapshot(841f, 674f, hinge(0f, 333f, 841f, 341f, vertical = false)))
        assertFalse(layout.isExpanded)
        assertEquals(WindowFrame(0f, 0f, 841f, 325f), layout.navigationFrame)
    }

    @Test fun aTabletopRailStaysInTheLargerPane() {
        val layout = resolveAdaptiveWindow(1000f, 1000f, snapshot = snapshot(1000f, 1000f, hinge(0f, 600f, 1000f, 608f, vertical = false)))
        assertTrue(layout.isExpanded)
        assertEquals(WindowFrame(0f, 0f, 1000f, 592f), layout.navigationFrame)
        assertEquals(layout.navigationFrame, layout.navigationActionFrame)
    }

    @Test fun aStaleSnapshotAfterAResizeIsIgnored() {
        val layout = resolveAdaptiveWindow(900f, 674f, snapshot = snapshot(390f, 844f, hinge(190f, 0f, 200f, 844f, vertical = true)))
        assertNull(layout.activeFeature)
    }

    private fun shape(width: Float, height: Float, fontScale: Float = 1f, sidebarHidden: Boolean = false) =
        resolveAdaptiveWindow(width, height, fontScale, sidebarHidden = sidebarHidden).let { Triple(it.navigation, it.contentFrame.width, it.listAndDetail?.first?.width) }

    @Test fun theTenSizesOfTheDesignPickTheirPanes() {
        assertEquals(Triple(NavigationKind.TabBar, 390f, null), shape(390f, 844f))
        assertEquals(Triple(NavigationKind.TabBar, 466f, null), shape(466f, 678f))
        assertEquals(Triple(NavigationKind.Rail, 581f, null), shape(669f, 951f))
        assertEquals(Triple(NavigationKind.Rail, 863f, 863f * 0.4f), shape(951f, 669f))
        assertEquals(Triple(NavigationKind.Rail, 662f, 320f), shape(750f, 832f))
        assertEquals(Triple(NavigationKind.Rail, 763f, 320f), shape(851f, 883f))
        assertEquals(Triple(NavigationKind.Rail, 712f, 320f), shape(800f, 1280f))
        assertEquals(Triple(NavigationKind.Sidebar, 1040f, 400f), shape(1280f, 800f))
        assertEquals(Triple(NavigationKind.Rail, 746f, 320f), shape(834f, 1210f))
        assertEquals(Triple(NavigationKind.Sidebar, 970f, 388f), shape(1210f, 834f))
    }

    @Test fun thePaneRuleTurnsExactlyAtItsLimits() {
        assertEquals(NavigationKind.TabBar, shape(599f, 900f).first)
        assertEquals(NavigationKind.Rail, shape(600f, 900f).first)
        assertEquals(NavigationKind.TabBar, shape(900f, 479f).first)
        assertEquals(NavigationKind.Rail, shape(900f, 480f).first)
        assertNull(shape(727f, 900f).third)
        assertEquals(320f, shape(728f, 900f).third)
        assertEquals(NavigationKind.Rail, shape(1099f, 900f).first)
        assertEquals(NavigationKind.Sidebar, shape(1100f, 900f).first)
        assertEquals(NavigationKind.Rail, shape(1103f, 900f, fontScale = 1.35f).first)
        assertEquals(NavigationKind.Sidebar, shape(1104f, 900f, fontScale = 2f).first)
        assertEquals(Triple(NavigationKind.Rail, 1192f, 400f), shape(1280f, 800f, sidebarHidden = true))
    }

    @Test fun insetsComeOffTheContentWidth() {
        val layout = resolveAdaptiveWindow(760f, 900f, insets = WindowEdges(top = 24f, right = 20f, left = 20f))
        assertEquals(WindowFrame(108f, 0f, 632f, 900f), layout.contentFrame)
        assertNull(layout.listAndDetail)
    }

    @Test fun rightToLeftPutsTheListBesideTheRailOnTheRight() {
        val (list, detail) = resolveAdaptiveWindow(851f, 883f, rtl = true).listAndDetail!!
        assertEquals(WindowFrame(443f, 0f, 320f, 883f), list)
        assertEquals(WindowFrame(0f, 0f, 443f, 883f), detail)
    }

    @Test fun listScreensKeepTheirDetailPaneAndOnePaneShowsTheTaskInFront() {
        val two = resolveAdaptiveWindow(851f, 883f)
        assertEquals(two.panes(PaneContent.List, false), two.panes(PaneContent.List, true))
        assertEquals(WindowFrame(408f, 0f, 443f, 883f), two.panes(PaneContent.List, false).task)
        val one = resolveAdaptiveWindow(669f, 951f)
        assertEquals(PaneFrames(one.contentFrame, null), one.panes(PaneContent.List, false))
        assertEquals(PaneFrames(null, one.contentFrame), one.panes(PaneContent.List, true))
    }

    @Test fun wideScreensGiveTheTaskFourHundredOrLetItCover() {
        val roomy = resolveAdaptiveWindow(968f, 883f)
        assertEquals(PaneFrames(roomy.contentFrame, null), roomy.panes(PaneContent.Wide, false))
        assertEquals(PaneFrames(WindowFrame(88f, 0f, 480f, 883f), WindowFrame(568f, 0f, 400f, 883f)), roomy.panes(PaneContent.Wide, true))
        val tight = resolveAdaptiveWindow(967f, 883f)
        assertEquals(PaneFrames(null, tight.contentFrame), tight.panes(PaneContent.Wide, true))
    }

    @Test fun guidedFlowsStayOneCenteredColumnAndTheTaskCoversThem() {
        val layout = resolveAdaptiveWindow(1280f, 800f)
        assertEquals(PaneFrames(WindowFrame(440f, 0f, 640f, 800f), null), layout.panes(PaneContent.Flow, false))
        assertEquals(PaneFrames(null, layout.contentFrame), layout.panes(PaneContent.Flow, true))
        val phone = resolveAdaptiveWindow(844f, 390f)
        assertEquals(PaneFrames(phone.contentFrame, null), phone.panes(PaneContent.Flow, false))
    }

    @Test fun everyScreenHasItsPaneKind() {
        fun kind(listed: MenuScreen?) = paneContent(processing = false, searching = false, listed = listed, tab = Screen.Focus, quickView = "projects")
        assertEquals(setOf(MenuScreen.Weekly, MenuScreen.Daily, MenuScreen.MindSweep), MenuScreen.entries.filter { kind(it) == PaneContent.Flow }.toSet())
        assertEquals(setOf(MenuScreen.Calendar, MenuScreen.Settings), MenuScreen.entries.filter { kind(it) == PaneContent.Wide }.toSet())
        assertEquals(PaneContent.Board, kind(MenuScreen.Board))
        for (tab in Screen.entries) assertEquals(PaneContent.List, paneContent(false, false, null, tab, "projects"))
        assertEquals(PaneContent.Wide, paneContent(false, false, null, Screen.Projects, "calendar"))
        assertEquals(PaneContent.List, paneContent(false, true, MenuScreen.Settings, Screen.Focus, "calendar"))
        assertEquals(PaneContent.Flow, paneContent(true, false, null, Screen.Inbox, "projects"))
    }

    @Test fun dialogsAreCenteredCardsAndStayOnTheirPane() {
        assertNull(resolveAdaptiveWindow(390f, 844f).let { it.dialogPlace(it.contentFrame) })
        val flat = resolveAdaptiveWindow(1280f, 800f, insets = WindowEdges(top = 24f, bottom = 48f))
        assertEquals(WindowFrame(360f, 36f, 560f, 704f), flat.dialogPlace(flat.contentDialogs(flat.listAndDetail!!.first))!!.card)
        val detail = flat.listAndDetail!!.second
        val onDetail = flat.dialogPlace(detail)!!
        assertEquals(detail.x + detail.width / 2, onDetail.card.x + onDetail.card.width / 2)
        assertEquals(WindowEdges(top = 36f, right = 1280f - onDetail.card.x - 560f, bottom = 60f, left = onDetail.card.x), onDetail.edges)
    }

    @Test fun aBentFoldKeepsEveryDialogInsideOneHalf() {
        val bent = resolveAdaptiveWindow(851f, 883f, snapshot = snapshot(851f, 883f, hinge(425f, 0f, 427f, 883f, vertical = true)))
        for (content in PaneContent.entries) for (taskOpen in listOf(false, true)) {
            val panes = bent.panes(content, taskOpen)
            for (area in listOfNotNull(panes.content?.let(bent::contentDialogs), panes.task?.let(bent::contentDialogs))) {
                val card = bent.dialogPlace(area)!!.card
                assertTrue("$content $taskOpen $card", card.x + card.width <= 425f || card.x >= 427f)
            }
        }
    }

    @Test fun onlyTheBoardRunsAcrossABentFoldWithoutATask() {
        val bent = resolveAdaptiveWindow(851f, 883f, snapshot = snapshot(851f, 883f, hinge(425f, 0f, 427f, 883f, vertical = true)))
        assertEquals(PaneFrames(bent.contentFrame, null), bent.panes(PaneContent.Board, false))
        assertEquals(bent.panes(PaneContent.List, true), bent.panes(PaneContent.Board, true))
        val pad = bent.acrossFold(bent.contentFrame)
        val header = WindowFrame(bent.contentFrame.x + pad.left, 0f, bent.contentFrame.width - pad.left - pad.right, 52f)
        assertTrue("$header", header.x + header.width <= 425f || header.x >= 427f)
        assertEquals(WindowEdges(), bent.acrossFold(bent.panes(PaneContent.List, false).content!!))
        val flat = resolveAdaptiveWindow(1280f, 800f)
        assertEquals(WindowEdges(), flat.acrossFold(flat.contentFrame))
    }

    @Test fun aBentVerticalFoldGivesEachPaneOneHalf() {
        val layout = resolveAdaptiveWindow(851f, 883f, snapshot = snapshot(851f, 883f, hinge(425f, 0f, 427f, 883f, vertical = true)))
        val halves = PaneFrames(WindowFrame(88f, 0f, 337f, 883f), WindowFrame(427f, 0f, 424f, 883f))
        assertEquals(halves, layout.panes(PaneContent.List, false))
        assertEquals(halves, layout.panes(PaneContent.Wide, true))
        assertEquals(PaneFrames(halves.task, null), layout.panes(PaneContent.Flow, false))
    }

    @Test fun aBentVerticalFoldTooNarrowForTwoPanesUsesTheLargerHalf() {
        val layout = resolveAdaptiveWindow(640f, 883f, snapshot = snapshot(640f, 883f, hinge(320f, 0f, 320f, 883f, vertical = true)))
        assertEquals(PaneFrames(WindowFrame(320f, 0f, 320f, 883f), null), layout.panes(PaneContent.List, false))
    }

    @Test fun aBentHorizontalFoldUsesOnePaneInTheLargerHalf() {
        val top = resolveAdaptiveWindow(883f, 851f, snapshot = snapshot(883f, 851f, hinge(0f, 426f, 883f, 426f, vertical = false)))
        assertEquals(PaneFrames(WindowFrame(0f, 0f, 883f, 418f), null), top.panes(PaneContent.List, false))
        val bottom = resolveAdaptiveWindow(883f, 851f, insets = WindowEdges(top = 24f, bottom = 24f), snapshot = snapshot(883f, 851f, hinge(0f, 300f, 883f, 300f, vertical = false)))
        assertEquals(PaneFrames(WindowFrame(88f, 308f, 795f, 543f), null), bottom.panes(PaneContent.List, false))
    }

    private val flip = resolveAdaptiveWindow(380f, 820f, insets = WindowEdges(top = 40f, bottom = 24f), snapshot = snapshot(380f, 820f, hinge(0f, 410f, 380f, 410f, vertical = false)))

    @Test fun belowSixHundredTheScreenRunsAcrossABentHorizontalFold() {
        val whole = WindowFrame(0f, 0f, 380f, 820f)
        for (content in PaneContent.entries) {
            assertEquals(PaneFrames(whole, null), flip.panes(content, false))
            assertEquals(PaneFrames(null, whole), flip.panes(content, true))
        }
        assertEquals(410f, flip.crossedFold!!.top)
        val tabletop = resolveAdaptiveWindow(841f, 674f, snapshot = snapshot(841f, 674f, hinge(0f, 333f, 841f, 341f, vertical = false)))
        assertEquals(PaneFrames(WindowFrame(0f, 0f, 841f, 325f), null), tabletop.panes(PaneContent.List, false))
        assertNull(tabletop.crossedFold)
    }

    @Test fun belowSixHundredDialogsStayAboveTheFoldAndTheMoreSheetBelowIt() {
        for (area in listOf(flip.panes(PaneContent.List, true).task!!, flip.contentDialogs(flip.contentFrame))) {
            assertEquals(WindowFrame(8f, 52f, 364f, 338f), flip.dialogPlace(area)!!.card)
        }
        val tabBar = 78f
        val more = moreSheetFrame(flip, tabBar)!!
        assertTrue("$more", 820f - tabBar - more.bottom - more.maxHeight >= 418f)
    }

    @Test fun aFoldNearTheTopOrTheTabBarStillLeavesTheLargerPart() {
        fun content(fold: Float) = resolveAdaptiveWindow(380f, 820f, snapshot = snapshot(380f, 820f, hinge(0f, fold, 380f, fold, vertical = false))).contentFrame
        assertEquals(WindowFrame(0f, 0f, 380f, 752f), content(760f))
        assertEquals(WindowFrame(0f, 108f, 380f, 712f), content(100f))
    }

    @Test fun anAnchoredMenuStaysInOneHalfOfACrossedFold() {
        val above = flip.foregroundFrame
        val below = flip.navigationActionFrame
        fun top(anchorTop: Float, anchorBottom: Float, height: Float) = menuTop(anchorTop, anchorBottom, height, above, below)
        assertEquals(148f, top(100f, 148f, 200f))
        assertEquals(80f, top(300f, 348f, 220f))
        assertEquals(556f, top(584f, 632f, 240f))
        assertEquals(500f, top(452f, 500f, 240f))
        for (height in listOf(48f, 160f, 240f, 354f)) for (anchor in 40..748 step 4) {
            val menu = top(anchor.toFloat(), anchor + 48f, height)
            assertTrue("$anchor $height $menu", menu >= 40f && menu + height <= 402f || menu >= 418f && menu + height <= 796f)
        }
    }

    @Test fun theCalendarDayPanelStaysBelowTheFoldAndMovesAboveItForTheKeyboard() {
        assertEquals(418f to 796f, dayPanelHalf(205f, 820f, false, flip.foregroundFrame, flip.navigationActionFrame))
        assertEquals(418f to 718f, dayPanelHalf(205f, 718f, false, flip.foregroundFrame, flip.navigationActionFrame))
        assertEquals(205f to 402f, dayPanelHalf(205f, 796f, true, flip.foregroundFrame, flip.navigationActionFrame))
    }

    @Test fun aToastOnTheFoldMovesAboveIt() {
        val fold = flip.crossedFold!!
        assertEquals(0f, foldShift(600f, 60f, fold))
        assertEquals(0f, foldShift(342f, 60f, fold))
        assertEquals(-38f, foldShift(380f, 60f, fold))
        assertEquals(-74f, foldShift(416f, 60f, fold))
        assertEquals(0f, foldShift(418f, 60f, fold))
    }

    @Test fun aSameWidthImeShrunkWindowKeepsTheHinge() {
        val layout = resolveAdaptiveWindow(900f, 400f, snapshot = snapshot(900f, 674f, hinge(446f, 0f, 454f, 674f, vertical = true)))
        assertFalse(layout.isExpanded)
        assertNotNull(layout.activeFeature)
        assertEquals(462f, layout.foregroundFrame.x)
        assertEquals(400f, layout.foregroundFrame.height)
    }

    @Test fun aHingeBelowTheImeViewportIsIgnored() {
        val layout = resolveAdaptiveWindow(674f, 400f, snapshot = snapshot(674f, 841f, hinge(0f, 418f, 674f, 423f, vertical = false)))
        assertNull(layout.activeFeature)
        assertEquals(WindowFrame(0f, 0f, 674f, 400f), layout.foregroundFrame)
    }

    @Test fun aTinyBottomPaneKeepsCompactActionsAboveTheHinge() {
        val layout = resolveAdaptiveWindow(841f, 430f, snapshot = snapshot(841f, 674f, hinge(0f, 400f, 841f, 420f, vertical = false)))
        assertFalse(layout.isExpanded)
        assertEquals(WindowFrame(0f, 0f, 841f, 392f), layout.navigationActionFrame)
    }

    @Test fun theMoreSheetFloatsBesideTheRailWithRnsNumbers() {
        assertNull(moreSheetFrame(resolveAdaptiveWindow(390f, 844f), 66f))
        assertEquals(MoreSheetFrame(bottom = 12f, left = 100f, maxHeight = 676f, width = 420f), moreSheetFrame(resolveAdaptiveWindow(1000f, 700f), 66f))
        assertEquals(480f, moreSheetFrame(resolveAdaptiveWindow(1000f, 700f, rtl = true), 66f)!!.left)
    }

    @Test fun withRailItemsAtTheTopTheMoreSheetOpensAtTheTopBesideTheRail() {
        assertEquals(MoreSheetFrame(bottom = 12f, left = 100f, maxHeight = 676f, width = 420f, top = 12f),
            moreSheetFrame(resolveAdaptiveWindow(1000f, 700f), 66f, railItemsAtTop = true))
        assertEquals(36f, moreSheetFrame(resolveAdaptiveWindow(1000f, 700f, insets = WindowEdges(top = 24f)), 66f, railItemsAtTop = true)!!.top)
        assertNull(moreSheetFrame(resolveAdaptiveWindow(1000f, 700f), 66f)!!.top)
    }
}
