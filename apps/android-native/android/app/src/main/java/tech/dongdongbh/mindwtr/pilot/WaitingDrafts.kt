package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import java.io.File


internal class WaitingDrafts(private val store: Workspace.RequestStore, private val workspace: String) {
    private val record = store.read()?.let { runCatching { JSONObject(it) }.getOrNull() }?.takeIf { it.optString("workspace") == workspace }
    private var starts = record?.optInt("starts") ?: 0
    private var justOpened: Map<String, Any> = emptyMap()

    var drafts: Map<String, Any> = open { draft -> record?.opt(draft) }
        private set

    val brokeTheStart: Boolean get() = starts >= STARTS_BEFORE_SET_ASIDE

    operator fun contains(draft: String): Boolean = draft in drafts


    fun startOpening() {
        starts += 1
        write()
    }


    fun hold(waiting: Map<String, Any>) {
        drafts = waiting
        justOpened = emptyMap()
        if (waiting.isEmpty()) starts = 0
        write()
    }


    fun opened(stillWaiting: Map<String, Any>) {
        justOpened = drafts - stillWaiting.keys
        drafts = stillWaiting
        write()
    }


    fun openedSafely() {
        if (justOpened.isNotEmpty()) hold(drafts)
    }

    private fun write() {
        val named = drafts + justOpened
        store.write(if (named.isEmpty()) null else JSONObject(named).put("workspace", workspace).put("starts", starts).toString())
    }

    companion object {
        const val STORE_KEY = "restartRecord"
        val NAMES = listOf("editorKey", "capturing", "captureModal", "processing")
        private const val STARTS_BEFORE_SET_ASIDE = 2


        fun open(named: (String) -> Any?): Map<String, Any> = NAMES.mapNotNull { draft -> named(draft)?.let { draft to it } }
            .filter { (draft, value) -> if (draft == "editorKey") value is String else value == true }.toMap()


        fun setAside(file: File, unopened: File) {
            unopened.mkdirs()
            file.renameTo(File(unopened, file.name))
        }
    }
}
