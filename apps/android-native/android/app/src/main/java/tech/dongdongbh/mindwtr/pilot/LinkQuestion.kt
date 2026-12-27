package tech.dongdongbh.mindwtr.pilot

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import org.json.JSONObject

private const val LINK_PREFS = "mindwtr-links"
private const val TRUSTED_TYPES = "always-open-types"

internal class TrustedLinkTypes(private val read: () -> Set<String>, private val write: (Set<String>) -> Unit) {
    var types by mutableStateOf(read())
        private set
    val shown get() = types.sorted().joinToString(", ")

    fun trust(type: String) = keep(types + type)

    fun reset() = keep(emptySet())

    private fun keep(next: Set<String>) {
        write(next)
        types = read()
    }
}

private var storedTrustedLinkTypes: TrustedLinkTypes? = null

internal fun trustedLinkTypes(context: Context): TrustedLinkTypes = storedTrustedLinkTypes ?: run {
    val prefs = context.applicationContext.getSharedPreferences(LINK_PREFS, Context.MODE_PRIVATE)
    TrustedLinkTypes(
        read = { prefs.getStringSet(TRUSTED_TYPES, emptySet()).orEmpty().toSet() },
        write = { prefs.edit().putStringSet(TRUSTED_TYPES, it).apply() },
    ).also { storedTrustedLinkTypes = it }
}

internal data class LinkQuestion(val href: String, val type: String, val answered: (String) -> Unit)

internal var linkQuestion by mutableStateOf<LinkQuestion?>(null)
    private set

internal enum class LinkAnswer { Open, Always, Cancel }

internal fun askBeforeOpening(link: LinkQuestion, trusted: TrustedLinkTypes, open: (LinkQuestion) -> Boolean) {
    if (linkQuestion != null) return
    if (link.type in trusted.types) link.answered(if (open(link)) "opened-always" else "failed") else linkQuestion = link
}

internal fun answerLinkQuestion(answer: LinkAnswer, trusted: TrustedLinkTypes, open: (LinkQuestion) -> Boolean) {
    val link = linkQuestion ?: return
    linkQuestion = null
    if (answer == LinkAnswer.Cancel) return link.answered("cancelled")
    if (answer == LinkAnswer.Always) trusted.trust(link.type)
    link.answered(if (open(link)) "opened" else "failed")
}

internal fun forgetLinkQuestion() { linkQuestion = null }

private fun openAskedLink(context: Context, link: LinkQuestion): Boolean = attemptExternalLink(link.href,
    open = { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(it)).addCategory(Intent.CATEGORY_BROWSABLE)) },
    failed = { linkCopyOffer = LinkCopyOffer(it) })

internal fun askExternalLink(context: Context, href: String, type: String, answered: (String) -> Unit) =
    askBeforeOpening(LinkQuestion(href, type, answered), trustedLinkTypes(context)) { openAskedLink(context, it) }

internal fun askExternalLink(context: Context, target: JSONObject, answered: (String) -> Unit) =
    askExternalLink(context, target.getString("href"), target.getString("linkType"), answered)

@Composable
internal fun LinkQuestionAlert() {
    val link = linkQuestion ?: return
    val context = LocalContext.current
    val answer = { answer: LinkAnswer -> answerLinkQuestion(answer, trustedLinkTypes(context)) { openAskedLink(context, it) } }
    ThemedAlert(t("links.askTitle"), link.href, listOf(
        AlertButton(t("common.open"), "default", "link-question-open") { answer(LinkAnswer.Open) },
        AlertButton(t("links.alwaysOpen").replace("{{type}}", link.type), "default", "link-question-always") { answer(LinkAnswer.Always) },
        AlertButton(t("common.cancel"), "cancel", "link-question-cancel") { answer(LinkAnswer.Cancel) },
    )) { answer(LinkAnswer.Cancel) }
}
