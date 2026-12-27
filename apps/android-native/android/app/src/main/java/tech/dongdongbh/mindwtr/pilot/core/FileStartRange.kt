package tech.dongdongbh.mindwtr.pilot.core

object FileStartRange {
    private val FROM_START = Regex("bytes=0-(\\d+)")

    fun byteCount(range: String?, limit: Long): Long? =
        range?.let(FROM_START::matchEntire)?.groupValues?.get(1)?.toLongOrNull()?.takeIf { it < limit }?.plus(1)
}
