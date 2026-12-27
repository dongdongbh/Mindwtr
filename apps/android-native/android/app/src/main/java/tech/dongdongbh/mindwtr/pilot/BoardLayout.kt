package tech.dongdongbh.mindwtr.pilot

import kotlin.math.abs
import kotlin.math.floor

const val BOARD_COLUMN_MIN_WIDTH = 260f
const val BOARD_COLUMN_GAP = 16f
const val BOARD_SIDE_BY_SIDE_MIN_WIDTH = 600f


fun boardSideBySide(pane: WindowFrame, fontScale: Float): Boolean =
    pane.width >= BOARD_SIDE_BY_SIDE_MIN_WIDTH * fontScale.coerceIn(1f, 1.35f) && pane.height >= EXPANDED_NAV_MIN_USABLE_HEIGHT

const val BOARD_COLUMN_FIT_WIDTH = BOARD_COLUMN_MIN_WIDTH * 0.9f
fun boardColumnWidth(available: Float, count: Int): Float {
    if (count <= 0) return BOARD_COLUMN_MIN_WIDTH
    val shared = floor((available - (count - 1) * BOARD_COLUMN_GAP) / count)
    return if (shared >= BOARD_COLUMN_FIT_WIDTH) shared else BOARD_COLUMN_MIN_WIDTH
}

fun boardDropColumn(center: Float, spans: List<Pair<String, Pair<Float, Float>>>, fallback: String): String =
    spans.minByOrNull { (_, span) -> if (center < span.first) span.first - center else if (center > span.second) center - span.second else 0f }?.first ?: fallback

fun boardSnapOffset(scroll: Float, step: Float, max: Float, velocity: Float): Float {
    if (step <= 0f || max <= 0f) return 0f
    val points = generateSequence(0f) { it + step }.takeWhile { it < max }.toList() + max
    val target = when {
        velocity > 0f -> points.firstOrNull { it > scroll + 0.5f } ?: max
        velocity < 0f -> points.lastOrNull { it < scroll - 0.5f } ?: 0f
        else -> points.minBy { abs(it - scroll) }
    }
    return target - scroll
}

data class BoardSplit(val start: Float, val width: Float, val gap: Float)

fun boardHingeSplit(width: Float, hingeStart: Float, hingeEnd: Float, margin: Float = BOARD_COLUMN_GAP): BoardSplit {
    val column = maxOf(0f, minOf(hingeStart, width - hingeEnd) - 2 * margin)
    return BoardSplit(hingeStart - margin - column, column, hingeEnd - hingeStart + 2 * margin)
}

fun boardEdge(finger: Float, viewport: Pair<Float, Float>, margin: Float, rtl: Boolean = false): Int {
    val edge = if (finger <= viewport.first + margin) -1 else if (finger >= viewport.second - margin) 1 else 0
    return if (rtl) -edge else edge
}
