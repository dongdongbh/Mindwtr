package tech.dongdongbh.mindwtr.pilot

import android.util.Log
import org.json.JSONObject
import tech.dongdongbh.mindwtr.pilot.core.CoreHost

private const val RELEASE_CHECK = "releaseCheck="


internal fun proofFields(message: String, fields: Map<String, Any>): JSONObject =
    JSONObject(fields).put("releaseCheck", message.substringAfter(RELEASE_CHECK, "").also { check(it.isNotEmpty()) { "A proof line names its release check" } })


internal fun InboxViewModel.logLine(message: String, vararg fields: Pair<String, Any>) {
    val context = proofFields(message, fields.toMap())
    Log.i(CoreHost.TAG, message + fields.joinToString("") { (name, value) -> " $name=$value" })
    anyTime({ it.logLine(message, context) }, {})
}
