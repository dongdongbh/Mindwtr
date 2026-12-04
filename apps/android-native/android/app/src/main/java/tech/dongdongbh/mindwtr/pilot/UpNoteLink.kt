package tech.dongdongbh.mindwtr.pilot

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext


internal fun attemptExternalLink(original: String, open: (String) -> Unit, failed: (String) -> Unit,
                                 logFailure: (Exception) -> Unit = {}): Boolean =
    try { open(original); true } catch (failure: Exception) { logFailure(failure); failed(original); false }


internal fun attemptUpNoteLink(original: String, open: (String) -> Unit, failed: (String) -> Unit): Boolean? =
    if (!isUpNoteLink(original)) null else attemptExternalLink(original, open, failed)

private fun isUpNoteLink(original: String) = original.startsWith("upnote://", ignoreCase = true)


internal data class LinkCopyOffer(val href: String, val copyFailed: Boolean = false)

internal var linkCopyOffer by mutableStateOf<LinkCopyOffer?>(null)


@Composable
internal fun LinkCopyAlert() {
    val offer = linkCopyOffer ?: return
    val context = LocalContext.current
    val close = { linkCopyOffer = null }
    if (offer.copyFailed) ThemedAlert(t("common.error"), t("markdown.copyLinkFailed"), onDismiss = close)
    else ThemedAlert(t("common.error"), t("markdown.openLinkFailed"), listOf(
        AlertButton(t("common.cancel"), "cancel", close),
        AlertButton(t("markdown.copyLink"), "default") {
            linkCopyOffer = try {
                (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("", offer.href))
                null
            } catch (_: Exception) {
                offer.copy(copyFailed = true)
            }
        },
    ), close)
}

private fun viewLink(context: Context, link: String) = context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)))


internal fun openExternalLink(context: Context, original: String, logFailure: (Exception) -> Unit = {}, diagnostic: (String) -> Unit) {
    val opened = attemptExternalLink(original, open = { viewLink(context, it) }, failed = { linkCopyOffer = LinkCopyOffer(it) }, logFailure)
    if (isUpNoteLink(original)) diagnostic(if (opened) "opened" else "failed")
}
