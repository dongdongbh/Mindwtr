package tech.dongdongbh.mindwtr.pilot.core

import java.util.Locale

object StableSyncJsonHash {
    private const val INITIAL_LEFT = 0x811c9dc5.toInt()
    private const val INITIAL_RIGHT = 0x9e3779b9.toInt()
    private const val LEFT_PRIME = 0x01000193
    private const val RIGHT_PRIME = 0x85ebca6b.toInt()

    fun hash(value: String): String {
        var left = INITIAL_LEFT
        var right = INITIAL_RIGHT
        for (index in 0 until value.length) {
            val code = value[index].code
            left = (left xor code) * LEFT_PRIME
            right = (right xor (code + index)) * RIGHT_PRIME
            right = right xor (right ushr 13)
        }
        return "%08x%08x".format(Locale.US, left, right)
    }
}
