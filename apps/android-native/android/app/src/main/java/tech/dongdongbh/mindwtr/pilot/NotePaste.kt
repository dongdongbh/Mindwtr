package tech.dongdongbh.mindwtr.pilot

import android.content.ClipData
import android.content.ContentResolver
import android.net.Uri
import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject
import tech.dongdongbh.mindwtr.pilot.core.CoreHost
import kotlin.coroutines.resume


internal const val PASTED_IMAGES = "mindwtr-pasted-images"


internal fun pastableImage(scheme: String?, authority: String?, mime: String?, ownPackage: String): Boolean =
    scheme == "content" && !authority.isNullOrEmpty() && !authority.startsWith(ownPackage) && mime?.startsWith("image/") == true


internal fun withoutPastedImages(typed: TextFieldValue): Pair<TextFieldValue, Int>? {
    val at = typed.text.indexOf(PASTED_IMAGES).takeIf { it >= 0 } ?: return null
    return TextFieldValue(typed.text.replace(PASTED_IMAGES, ""), TextRange(at)) to at
}


internal fun imageInsertion(text: String, start: Int, end: Int, ids: List<String>): TextFieldValue? {
    if (ids.isEmpty() || start < 0 || start > end || end > text.length) return null
    val lead = if (start > 0 && text[start - 1] != '\n') "\n" else ""
    val trail = if (end < text.length && text[end] != '\n') "\n" else ""
    val inserted = lead + ids.joinToString("\n\n") { "![Image](mindwtr://attachment/$it)" }
    return TextFieldValue(text.substring(0, start) + inserted + trail + text.substring(end), TextRange(start + inserted.length))
}


internal suspend fun InboxViewModel.htmlPasteMarkdown(html: String): String? =
    if (html.length > 8_000_000) null else suspendCancellableCoroutine { done ->
        background(emptyList(), { runtime -> runtime.menuRead("htmlPaste", JSONObject().put("html", html).toString()) },
            always = { if (done.isActive) done.resume(null) }) { reply, _ ->
            if (done.isActive) done.resume(if (reply.isNull("markdown")) null else reply.getString("markdown"))
        }
    }


internal class NotePasteClipboard(
    private val platform: Clipboard,
    private val resolver: ContentResolver,
    private val ownPackage: String,
    private val htmlMarkdown: suspend (String) -> String?,
) : Clipboard {
    var images: List<Uri> = emptyList()
        private set

    override val nativeClipboard get() = platform.nativeClipboard

    override suspend fun setClipEntry(clipEntry: ClipEntry?) = platform.setClipEntry(clipEntry)

    override suspend fun getClipEntry(): ClipEntry? {
        val entry = platform.getClipEntry() ?: return null
        val clip = entry.clipData
        val found = withContext(Dispatchers.IO) {
            (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }.filter { uri ->
                pastableImage(uri.scheme, uri.authority, runCatching { resolver.getType(uri) }.getOrNull(), ownPackage)
            }
        }
        if (found.isNotEmpty()) {
            images = found
            return ClipEntry(ClipData.newPlainText("", PASTED_IMAGES))
        }
        val html = (0 until clip.itemCount).firstNotNullOfOrNull { clip.getItemAt(it).htmlText } ?: return entry
        val markdown = htmlMarkdown(html) ?: return entry
        return ClipEntry(ClipData.newPlainText("", markdown))
    }
}


@Composable
internal fun NotePasteScope(model: InboxViewModel, taskId: String, content: @Composable (NotePaste) -> Unit) {
    val platform = LocalClipboard.current
    val context = LocalContext.current
    val paste = remember(platform, model, taskId) {
        NotePaste(model, taskId, NotePasteClipboard(platform, context.contentResolver, context.packageName) { html -> model.htmlPasteMarkdown(html) })
    }
    CompositionLocalProvider(LocalClipboard provides paste.clipboard) { content(paste) }
}


internal class NotePaste(private val model: InboxViewModel, private val taskId: String, val clipboard: NotePasteClipboard) {
    fun typed(typed: TextFieldValue, current: () -> TextFieldValue, apply: (TextFieldValue) -> Unit): TextFieldValue {
        val (cleaned, at) = withoutPastedImages(typed) ?: return typed
        val uris = clipboard.images
        model.attachments.addPasted(AttachmentOwner("task", taskId), uris) { ids ->
            Log.i(CoreHost.TAG, "Native Android note images pasted releaseCheck=v1.4.1/android-note-paste-images count=${ids.size} requested=${uris.size}")
            val now = current()
            val start = if (now.text == cleaned.text) at else now.text.length
            imageInsertion(now.text, start, start, ids)?.let(apply)
        }
        return cleaned
    }
}
