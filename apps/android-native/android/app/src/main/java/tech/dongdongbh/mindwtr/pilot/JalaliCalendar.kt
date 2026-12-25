package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

private const val DAY_MILLIS = 86_400_000L
private const val EPOCH_WEEKDAY = 4
private const val DAY_BEFORE_YEAR_ONE = -492_268L
private const val DAYS_BEFORE_ESFAND = 336
private const val GRID_CELLS = 42

internal fun epochDay(day: String?): Long? = pickerStart(day)?.let { (year, month, date) -> epochDay(year, month, date) }

private fun epochDay(year: Int, month: Int, date: Int): Long =
    utcCalendar().apply { set(year, month, date) }.timeInMillis.floorDiv(DAY_MILLIS)

internal fun isoDay(epochDay: Long): String =
    utcCalendar().apply { timeInMillis = epochDay * DAY_MILLIS }.let { pickedDay(it[Calendar.YEAR], it[Calendar.MONTH], it[Calendar.DAY_OF_MONTH]) }

internal fun localToday(): Long = Calendar.getInstance(Locale.US).let { epochDay(it[Calendar.YEAR], it[Calendar.MONTH], it[Calendar.DAY_OF_MONTH]) }

private fun utcCalendar() = GregorianCalendar(TimeZone.getTimeZone("UTC"), Locale.US).apply { clear() }

internal val PICKER_DAYS: LongRange = epochDay(1900, Calendar.JANUARY, 1)..epochDay(2100, Calendar.DECEMBER, 31)

internal fun pickerDays(min: String?, max: String?): LongRange = (epochDay(min) ?: PICKER_DAYS.first)..(epochDay(max) ?: PICKER_DAYS.last)

internal fun openingDay(start: String?, today: Long, days: LongRange): Long = (epochDay(start) ?: today).coerceIn(days)

private fun nowruz(year: Int): Long = DAY_BEFORE_YEAR_ONE + 365L * (year - 1) + (8 * year + 21) / 33

internal data class JalaliDate(val year: Int, val month: Int, val day: Int)

internal data class JalaliMonth(val year: Int, val month: Int) {
    val firstDay: Long get() = nowruz(year) + 30 * (month - 1) + minOf(month - 1, 6)
    val length: Int get() = when {
        month <= 6 -> 31
        month <= 11 -> 30
        else -> (nowruz(year + 1) - nowruz(year)).toInt() - DAYS_BEFORE_ESFAND
    }
    val days: LongRange get() = firstDay until firstDay + length

    operator fun plus(months: Int): JalaliMonth = (year * 12 + month - 1 + months).let { JalaliMonth(it.floorDiv(12), it.mod(12) + 1) }

    companion object {
        fun of(epochDay: Long): JalaliMonth = jalaliDate(epochDay).let { JalaliMonth(it.year, it.month) }
    }
}

internal fun jalaliDate(epochDay: Long): JalaliDate {
    val guess = ((epochDay - DAY_BEFORE_YEAR_ONE) / 366).toInt()
    val year = generateSequence(guess) { it + 1 }.first { epochDay < nowruz(it + 1) }
    val dayOfYear = (epochDay - nowruz(year)).toInt()
    val month = if (dayOfYear < 186) dayOfYear / 31 + 1 else (dayOfYear - 186) / 30 + 7
    return JalaliDate(year, month, (epochDay - JalaliMonth(year, month).firstDay).toInt() + 1)
}

private fun weekdayOf(epochDay: Long): Int = (epochDay + EPOCH_WEEKDAY).mod(7)

internal fun monthCells(month: JalaliMonth, weekStart: Int): List<Long?> {
    val blanks = (weekdayOf(month.firstDay) - weekStart).mod(7)
    return List(GRID_CELLS) { index -> (month.firstDay + index - blanks).takeIf { it in month.days } }
}

internal class JalaliNames(val weekStart: Int, private val months: List<String>, private val weekdays: List<String>, private val weekdaysShort: List<String>) {
    fun title(month: JalaliMonth): String = "${months[month.month - 1]} ${month.year}"
    fun weekday(epochDay: Long): String = weekdays[weekdayOf(epochDay)]
    fun spoken(epochDay: Long): String = "${weekday(epochDay)} ${jalaliDate(epochDay).day} ${title(JalaliMonth.of(epochDay))}"
    fun weekdaysFromStart(): List<String> = List(7) { weekdaysShort[(weekStart + it) % 7] }

    companion object {
        fun of(reply: JSONObject?): JalaliNames? = reply?.let {
            JalaliNames(it.getInt("weekStart"), it.getJSONArray("months").texts(), it.getJSONArray("weekdays").texts(), it.getJSONArray("weekdaysShort").texts())
        }

        private fun JSONArray.texts() = List(length()) { getString(it) }
    }
}
