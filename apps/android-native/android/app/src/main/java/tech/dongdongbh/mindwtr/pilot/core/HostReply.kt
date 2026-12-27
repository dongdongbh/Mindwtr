package tech.dongdongbh.mindwtr.pilot.core

import org.json.JSONObject


class CoreRefusal(message: String, val userText: String?) : IllegalStateException(message)

internal fun coreRefusal(result: JSONObject) = CoreRefusal(result.getString("error"), result.optString("userText").ifEmpty { null })

internal fun replyValue(result: JSONObject): JSONObject {
    if (!result.getBoolean("ok")) throw coreRefusal(result)
    return if (result.isNull("value")) JSONObject() else result.getJSONObject("value")
}
