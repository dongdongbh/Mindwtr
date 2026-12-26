package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FileStartRangeTest {
    @Test fun countsTheBytesOfARangeFromTheFileStart() {
        assertEquals(64L, FileStartRange.byteCount("bytes=0-63", 1000))
        assertEquals(1000L, FileStartRange.byteCount("bytes=0-999", 1000))
    }

    @Test fun leavesEveryOtherRequestToTheResponseLimit() {
        for (range in listOf(null, "", "bytes=0-", "bytes=64-127", "bytes=-64", "bytes=0-63,100-120", "bytes=0-1000", "bytes=0-99999999999999999999"))
            assertNull("range $range", FileStartRange.byteCount(range, 1000))
    }
}
