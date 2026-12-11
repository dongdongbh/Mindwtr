package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class BoardLayoutTest {
    private fun safe(width: Float, height: Float) = resolveAdaptiveWindow(width, height, insets = WindowEdges(top = 24f, bottom = 24f)).foregroundFrame

    @Test fun phonesStackTheColumnsInBothOrientations() {
        assertFalse(boardSideBySide(safe(360f, 780f), 1f))
        assertFalse(boardSideBySide(safe(780f, 360f), 1f))
        assertFalse(boardSideBySide(safe(412f, 915f), 1f))
    }

    @Test fun tabletsAndUnfoldedFoldsPlaceTheColumnsSideBySide() {
        assertTrue(boardSideBySide(safe(1280f, 800f), 1f))
        assertTrue(boardSideBySide(safe(800f, 1280f), 1f))
        assertTrue(boardSideBySide(safe(673f, 841f), 1f))
        assertTrue(boardSideBySide(safe(841f, 673f), 1f))
    }

    @Test fun largeTextNeedsAWiderWindow() {
        assertTrue(boardSideBySide(safe(673f, 841f), 1.1f))
        assertFalse(boardSideBySide(safe(673f, 841f), 1.3f))
        assertTrue(boardSideBySide(safe(1280f, 800f), 2f))
    }

    @Test fun aSeparatingHingeLeavesTheBoardInTheLargerPane() {
        val book = FoldFeature(336f, 0f, 337f, 841f, vertical = true, separating = true, fullOcclusion = false)
        val pane = resolveAdaptiveWindow(673f, 841f, snapshot = WindowSnapshot(673f, 841f, listOf(book))).foregroundFrame
        assertTrue(pane.x + pane.width <= book.left || pane.x >= book.right)
        assertFalse(boardSideBySide(pane, 1f))
        assertEquals(WindowEdges(left = pane.x, top = 0f, right = 673f - pane.width - pane.x, bottom = 0f), insideFrame(WindowFrame(0f, 0f, 673f, 841f), pane))
    }

    @Test fun insideFrameKeepsTheBoardOnOneSideOfAHorizontalHinge() {
        val board = WindowFrame(0f, 80f, 841f, 593f)
        val top = WindowFrame(0f, 0f, 841f, 320f)
        assertEquals(WindowEdges(top = 0f, right = 0f, bottom = 673f - 320f, left = 0f), insideFrame(board, top))
        val bottom = WindowFrame(0f, 360f, 841f, 313f)
        assertEquals(WindowEdges(top = 280f, right = 0f, bottom = 0f, left = 0f), insideFrame(board, bottom))
        assertEquals(WindowEdges(), insideFrame(board, WindowFrame(0f, 0f, 841f, 673f)))
    }

    @Test fun columnsKeepAReadableWidthAndShareSpareRoom() {
        assertEquals(BOARD_COLUMN_MIN_WIDTH, boardColumnWidth(800f, 5), 0.01f)
        assertEquals(387f, boardColumnWidth(2000f, 5), 0.01f)
        assertEquals(BOARD_COLUMN_MIN_WIDTH, boardColumnWidth(0f, 0), 0.01f)
    }

    @Test fun columnsShrinkATenthToFitWithoutScrolling() {
        assertEquals(236f, boardColumnWidth(1248f, 5), 0.01f)
        assertEquals(234f, boardColumnWidth(1234f, 5), 0.01f)
        assertEquals(BOARD_COLUMN_MIN_WIDTH, boardColumnWidth(1180f, 5), 0.01f)
    }

    private val spans = listOf("inbox" to (16f to 276f), "next" to (292f to 552f), "waiting" to (568f to 828f))

    @Test fun aDropLandsOnTheColumnUnderTheCardCenter() {
        assertEquals("inbox", boardDropColumn(100f, spans, "next"))
        assertEquals("next", boardDropColumn(400f, spans, "inbox"))
        assertEquals("waiting", boardDropColumn(828f, spans, "inbox"))
    }

    @Test fun aDropInAGapOrPastTheEdgeLandsOnTheNearestColumn() {
        assertEquals("inbox", boardDropColumn(280f, spans, "waiting"))
        assertEquals("next", boardDropColumn(290f, spans, "waiting"))
        assertEquals("inbox", boardDropColumn(-500f, spans, "waiting"))
        assertEquals("waiting", boardDropColumn(5000f, spans, "inbox"))
    }

    @Test fun aDropWithNoMeasuredColumnsStaysInItsColumn() {
        assertEquals("next", boardDropColumn(400f, emptyList(), "next"))
    }

    @Test fun edgeScrollPushesTowardTheNearEdgeAndFlipsForRightToLeft() {
        assertEquals(-1, boardEdge(10f, 0f to 1000f, 72f))
        assertEquals(1, boardEdge(990f, 0f to 1000f, 72f))
        assertEquals(0, boardEdge(500f, 0f to 1000f, 72f))
        assertEquals(1, boardEdge(10f, 0f to 1000f, 72f, rtl = true))
        assertEquals(-1, boardEdge(990f, 0f to 1000f, 72f, rtl = true))
    }

    @Test fun aFlingStopsAtAColumnEdgeInItsDirection() {
        assertEquals(276f - 100f, boardSnapOffset(100f, 276f, 1000f, 2000f), 0.01f)
        assertEquals(0f - 100f, boardSnapOffset(100f, 276f, 1000f, -2000f), 0.01f)
        assertEquals(552f - 500f, boardSnapOffset(500f, 276f, 1000f, 0f), 0.01f)
        assertEquals(0f, boardSnapOffset(552f, 276f, 1000f, 0f), 0.01f)
    }

    @Test fun theLastSnapIsTheEndOfTheBoard() {
        assertEquals(1000f - 900f, boardSnapOffset(900f, 276f, 1000f, 2000f), 0.01f)
        assertEquals(1000f - 990f, boardSnapOffset(990f, 276f, 1000f, 0f), 0.01f)
        assertEquals(0f, boardSnapOffset(1000f, 276f, 1000f, 2000f), 0.01f)
        assertEquals(0f, boardSnapOffset(0f, 276f, 1000f, -2000f), 0.01f)
        assertEquals(0f, boardSnapOffset(0f, 276f, 0f, 2000f), 0.01f)
    }

    @Test fun aBookHingeFallsInTheGapBetweenTwoColumnsAtEverySnap() {
        val split = boardHingeSplit(673f, 336f, 337f)
        assertEquals(16f, split.start, 0.01f)
        assertEquals(304f, split.width, 0.01f)
        assertEquals(33f, split.gap, 0.01f)
        for (shift in 0..4) {
            val offset = shift * (split.width + split.gap)
            for (index in 0..5) {
                val left = split.start + index * (split.width + split.gap) - offset
                val right = left + split.width
                assertTrue(right <= 336f || left >= 337f)
            }
        }
    }

    @Test fun anOffCenterHingeStillLandsInAGap() {
        val split = boardHingeSplit(673f, 300f, 301f)
        val step = split.width + split.gap
        for (index in 0..5) {
            val left = split.start + index * step
            assertTrue(left + split.width <= 300f || left >= 301f)
            assertTrue(left - step + split.width <= 300f || left - step >= 301f)
        }
        assertTrue(split.start >= 16f)
        assertTrue(split.start + split.width <= 300f - 16f + 0.01f)
    }
}
