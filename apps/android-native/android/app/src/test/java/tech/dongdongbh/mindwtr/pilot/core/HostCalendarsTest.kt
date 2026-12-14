package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlin.random.Random

private const val FIRST_YEAR_ONE_MILLI = -62_135_596_800_000L
private const val LAST_YEAR_9999_MILLI = 253_402_300_799_999L

class HostCalendarsTest {
    @Test fun thePairIsGrantedOnlyWhenBothAre() {
        assertEquals("granted", HostCalendars.status(listOf(true, true), listOf(true, true)))
        assertEquals("undetermined", HostCalendars.status(listOf(true, false), listOf(true, true)))
    }

    @Test fun neverAskedIsUndeterminedAndRefusedOnceAskedIsDenied() {
        assertEquals("undetermined", HostCalendars.status(listOf(false, false), listOf(false, false)))
        assertEquals("denied", HostCalendars.status(listOf(false, false), listOf(true, true)))
        assertEquals("undetermined", HostCalendars.status(listOf(false, false), listOf(true, false)))
    }

    private class Rows(private val found: Boolean, private val description: String?) : AutoCloseable {
        var closed = false
        fun first() = found
        fun description() = description
        override fun close() { closed = true }
    }

    @Test fun anEventReadThatGetsNoCursorFailsSoCoreKeepsTheRowAsRnDoesFor9541eec09() {
        val failure = assertThrows(IllegalStateException::class.java) { (null as Rows?).liveDescription(Rows::first, Rows::description) }
        assertEquals(CalendarPushWrites.EVENT_READ_FAILED, failure.message)
        assertFalse(failure.message!!.lowercase().contains("not found"))
    }

    private val javaTimeIso = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    @Test fun eventTimesFormatAsTheApi26FormatterDid() {
        val random = Random(1674)
        val millis = listOf(0L, -1L, 1L, 999L, -999L, 1_780_000_000_000L, FIRST_YEAR_ONE_MILLI, LAST_YEAR_9999_MILLI, 951_782_400_000L) +
            List(5000) { random.nextLong(FIRST_YEAR_ONE_MILLI, LAST_YEAR_9999_MILLI + 1) }
        millis.forEach { assertEquals("$it", javaTimeIso.format(Instant.ofEpochMilli(it)), HostCalendars.iso(it)) }
    }

    @Test fun rangeBoundsParseAsInstantParseDid() {
        val random = Random(24)
        val texts = listOf("2026-06-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "2026-10-01T00:00:00Z", "2026-10-01T00:00:00.5Z",
            "2026-10-01T00:00:00.12Z", "2026-10-01T23:59:59.123456Z", "1969-12-31T23:59:59.999999999Z", "1969-12-31T23:59:59.5Z",
            "2024-02-29T12:00:00.000Z", "0001-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z", "2026-10-01t00:00:00.000z") +
            List(2000) { Instant.ofEpochMilli(random.nextLong(FIRST_YEAR_ONE_MILLI, LAST_YEAR_9999_MILLI + 1)).toString() } +
            List(2000) { javaTimeIso.format(Instant.ofEpochMilli(random.nextLong(FIRST_YEAR_ONE_MILLI, LAST_YEAR_9999_MILLI + 1))) }
        texts.forEach { assertEquals(it, Instant.parse(it).toEpochMilli(), HostCalendars.epochMillis(it)) }
    }

    @Test fun malformedRangeBoundsAndOffsetsAreRefused() {
        listOf("", "2026-10-01", "2026-10-01T00:00Z", "2026-02-30T00:00:00.000Z", "2026-13-01T00:00:00.000Z", "2026-10-01T24:00:00.000Z",
            "2026-10-01T00:00:00.000", "2026-10-01T00:00:00.Z", "2026-10-01T00:00:00.1234567890Z", "2026-10-01T00:00:00.000+01:00",
            " 2026-10-01T00:00:00.000Z").forEach { text ->
            assertThrows(text, IllegalArgumentException::class.java) { HostCalendars.epochMillis(text) }
        }
    }

    @Test fun anEventReadReturnsTheNotesOrNothingWhenNoLiveEventMatches() {
        val notes = Rows(found = true, description = "Mindwtr-Task-ID: t1")
        assertEquals("Mindwtr-Task-ID: t1", notes.liveDescription(Rows::first, Rows::description))
        assertTrue(notes.closed)
        assertEquals("", Rows(found = true, description = null).liveDescription(Rows::first, Rows::description))
        assertNull(Rows(found = false, description = "x").liveDescription(Rows::first, Rows::description))
    }
}
