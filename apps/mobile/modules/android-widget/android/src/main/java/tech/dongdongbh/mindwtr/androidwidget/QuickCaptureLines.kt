package tech.dongdongbh.mindwtr.androidwidget

internal object QuickCaptureLines {
  data class OneTask(val title: String, val note: String)

  private const val PREVIEW_LINES = 5
  private val blankLine = Regex("""\n[ \t]*\n""")
  private val noteCommand = Regex("""(?:^|\s)/note:""", RegexOption.IGNORE_CASE)

  fun split(text: String, listToken: String = ""): List<String> {
    val normalized = withoutLoneToken(text, listToken)
    val lines = trimmedLines(normalized)
    if (lines.isNotEmpty() && blankLine.containsMatchIn(normalized)) return listOf(lines.joinToString(" "))
    if (listToken.isEmpty() || lines.isEmpty()) return lines
    val held = heldToken(listToken)
    if (held.find(lines.first())?.range?.first != 0) return lines
    return lines.map { if (held.containsMatchIn(it)) it else "$listToken $it" }
  }

  fun withoutLoneToken(text: String, listToken: String): String {
    val normalized = normalized(text)
    if (listToken.isEmpty()) return normalized
    return normalized.replace(Regex("""^\s*${Regex.escape(listToken)}[ \t]*\n\s*(?=\S)""")) { "$listToken " }
  }

  private fun heldToken(listToken: String): Regex {
    val marker = listToken.first()
    val name = Regex.escape(listToken.drop(1).trim('"'))
    val plain = if (listToken.contains('"')) "" else """$name(?![\p{L}\p{N}_/-])|"""
    return Regex("""(?:^|\s)$marker(?:$plain"$name")""", RegexOption.IGNORE_CASE)
  }

  fun asOneTask(text: String, typedNote: String): OneTask {
    val normalized = normalized(text)
    val command = noteCommand.find(normalized)
    val title: String
    val rest: String
    if (command != null) {
      title = trimmedLines(normalized.substring(0, command.range.last + 1 - "/note:".length)).joinToString(" ")
      rest = normalized.substring(command.range.last + 1).trim()
    } else {
      val lines = normalized.split('\n')
      val first = lines.indexOfFirst { it.isNotBlank() }
      title = lines.getOrNull(first)?.trim().orEmpty()
      rest = lines.drop(first + 1).joinToString("\n").trim()
    }
    return OneTask(title, listOf(typedNote.trim(), rest).filter { it.isNotEmpty() }.joinToString("\n"))
  }

  fun preview(lines: List<String>, moreLabel: String): String {
    val shown = lines.take(PREVIEW_LINES)
    val hidden = lines.size - shown.size
    return (shown + if (hidden > 0) listOf(moreLabel.replace("{{count}}", hidden.toString())) else emptyList()).joinToString("\n")
  }

  private fun normalized(text: String) = text.replace("\r\n", "\n").replace('\r', '\n')
  private fun trimmedLines(text: String) = text.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
}
