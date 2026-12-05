package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject


internal val AREA_SORTS = listOf("sortName" to "projects.sortByName", "sortColor" to "projects.sortByColor")


internal fun areaMoveIntents(order: List<String>, id: String): Pair<JSONObject?, JSONObject?> {
    val index = order.indexOf(id)
    if (index < 0) return null to null
    val up = if (index > 0) JSONObject().put("kind", "moveUp").put("areaId", id) else null
    val down = order.getOrNull(index + 1)?.let { JSONObject().put("kind", "moveUp").put("areaId", it) }
    return up to down
}
