package tech.dongdongbh.mindwtr.androidwidget

internal object QuickCaptureLines {
  data class OneTask(val title: String, val note: String)

  private const val PREVIEW_LINES = 5
  private val blankLine = Regex("""\n[ \t]*\n""")
  private val noteCommand = Regex("""(?:^|\s)/note:""", RegexOption.IGNORE_CASE)

  fun split(text: String): List<String> {
    val normalized = normalized(text)
    val lines = trimmedLines(normalized)
    return if (lines.isNotEmpty() && blankLine.containsMatchIn(normalized)) listOf(lines.joinToString(" ")) else lines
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
