package tech.dongdongbh.mindwtr.pilot

import tech.dongdongbh.mindwtr.pilot.core.CoreRefusal

private val ERROR_CODE = Regex("[A-Z][A-Z_]+")
private const val ACTION_FAILED_ENGLISH = "Couldn't complete this action. Try again."
private const val PROGRAMMER_ERROR = "INVALID_INPUT"
private const val REASON_MAX_LENGTH = 160
private const val SAME_CODE_LOG_MS = 1_000L

internal class ErrorMessage(val text: String, val replacedCode: String?)

internal fun errorMessage(failure: Throwable): ErrorMessage =
    (failure as? CoreRefusal)?.userText?.let { ErrorMessage(it, null) } ?: errorMessage(failure.message.orEmpty())

internal fun errorMessage(raw: String): ErrorMessage {
    val code = raw.substringBefore(':').takeIf(ERROR_CODE::matches)
    val detail = if (code == null) raw else raw.drop(code.length + 1).trimStart(' ')
    val english = Labels.language.let { it.isNullOrEmpty() || it == "en" }
    val generic = Labels.loadedOr("settings.feedback.actionFailed", ACTION_FAILED_ENGLISH)
    if (code == PROGRAMMER_ERROR) return ErrorMessage(generic, code)
    if (Labels.isTranslated(detail) || (code == null && english && raw.isNotEmpty())) return ErrorMessage(detail, null)
    return ErrorMessage(shownReason(detail)?.let { "$generic ($it)" } ?: generic, code ?: "unknown")
}

private fun shownReason(detail: String): String? = detail.lineSequence().first().trim()
    .takeIf { it.isNotEmpty() && it.length <= REASON_MAX_LENGTH && it.none { char -> char in "/\\@" } }

internal class ReplacedErrorLog(private val now: () -> Long) {
    private var last: Pair<String, Long>? = null

    @Synchronized fun due(code: String): Boolean {
        val at = now()
        if (last?.let { (sameCode, loggedAt) -> sameCode == code && at - loggedAt < SAME_CODE_LOG_MS } == true) return false
        last = code to at
        return true
    }
}
