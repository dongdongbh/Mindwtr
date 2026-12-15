package tech.dongdongbh.mindwtr.pilot.core

import java.util.Base64

object NativeBase64 {
    private val validChar = BooleanArray(128).apply {
        for (c in 'A'..'Z') this[c.code] = true
        for (c in 'a'..'z') this[c.code] = true
        for (c in '0'..'9') this[c.code] = true
        this['+'.code] = true
        this['/'.code] = true
    }

    fun encode(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun decode(text: String): ByteArray {
        if (text.length % 4 != 0) throw IllegalArgumentException("unreadable body")
        if (text.isEmpty()) return ByteArray(0)
        val padding = if (text[text.length - 1] == '=') {
            if (text[text.length - 2] == '=') 2 else 1
        } else {
            0
        }
        val dataEnd = text.length - padding
        for (index in 0 until dataEnd) {
            val code = text[index].code
            if (code >= 128 || !validChar[code]) throw IllegalArgumentException("unreadable body")
        }
        return Base64.getDecoder().decode(text)
    }
}
