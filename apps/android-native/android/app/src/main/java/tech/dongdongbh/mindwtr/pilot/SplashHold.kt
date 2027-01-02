package tech.dongdongbh.mindwtr.pilot

const val SPLASH_MINIMUM_MS = 500L

fun splashHoldMs(shownForMs: Long, openedFromLauncher: Boolean): Long =
    if (openedFromLauncher) (SPLASH_MINIMUM_MS - shownForMs).coerceIn(0, SPLASH_MINIMUM_MS) else 0
