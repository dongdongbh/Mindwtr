package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class NativeBase64Test {
    private val fullByteRange = ByteArray(256) { it.toByte() }
    private val fullByteRangeBase64 =
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0BBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWltcXV5fYGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn+AgYKDhIWGh4iJiouMjY6PkJGSk5SVlpeYmZqbnJ2en6ChoqOkpaanqKmqq6ytrq+wsbKztLW2t7i5uru8vb6/wMHCw8TFxsfIycrLzM3Oz9DR0tPU1dbX2Nna29zd3t/g4eLj5OXm5+jp6uvs7e7v8PHy8/T19vf4+fr7/P3+/w=="

    @Test
    fun encodesAndDecodesEmptyPaddingLengthsAndFullByteRange() {
        val cases = listOf(
            "" to ByteArray(0),
            "qw==" to byteArrayOf(0xab.toByte()),
            "q80=" to byteArrayOf(0xab.toByte(), 0xcd.toByte()),
            "q83v" to byteArrayOf(0xab.toByte(), 0xcd.toByte(), 0xef.toByte()),
            fullByteRangeBase64 to fullByteRange,
        )
        for ((expectedBase64, bytes) in cases) {
            assertEquals(expectedBase64, NativeBase64.encode(bytes))
            assertArrayEquals(bytes, NativeBase64.decode(expectedBase64))
        }
    }

    @Test
    fun rejectsMalformedBase64Inputs() {
        val malformed = listOf("abc", "ey*0", "e=J0", "====", "eyJ0\n", "eyJ0\n   ", "AA==    ", "eyJ0ZX\u00e90")
        for (text in malformed) {
            assertThrows(text, IllegalArgumentException::class.java) {
                NativeBase64.decode(text)
            }
        }
    }
}
