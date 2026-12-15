package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertEquals
import org.junit.Test

class StableSyncJsonHashTest {
    private val goldenCases = listOf(
        Triple("empty", "", "811c9dc59e3779b9"),
        Triple("single-a", "a", "e40c292cf89b99aa"),
        Triple("empty-obj", "{}", "5465b825fabc98ff"),
        Triple(
            "empty-doc",
            """{"areas":[],"people":[],"projects":[],"sections":[],"settings":{},"tasks":[]}""",
            "f5d77c4565f9d4de",
        ),
        Triple("bmp-non-ascii", "é中文日本語한국어—€", "9e07bc9e49d3b772"),
        Triple("emoji-surrogates", "😀🚀👩🏽‍💻", "e3df9da7779ab91f"),
        Triple("controls-and-seps", "\u0000\u0001\u001f\n\r\t\"\\\u2028\u2029", "45480068df76f337"),
        Triple("high-bmp", "\ufffe\uffff", "3e7c963a7fdc6648"),
        Triple("lone-surrogates", "\ud800\udfff", "f7241ea0e172ad08"),
        Triple("long-unicode", "abcé😀".repeat(20_000), "3f36db0512638c96"),
    )

    @Test
    fun matchesJavaScriptHashStableSyncJsonPassForAllVectors() {
        for ((name, input, expected) in goldenCases) {
            assertEquals(name, expected, StableSyncJsonHash.hash(input))
        }
    }
}
