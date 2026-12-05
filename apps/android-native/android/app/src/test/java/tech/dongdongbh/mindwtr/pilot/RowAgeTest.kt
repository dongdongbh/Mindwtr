package tech.dongdongbh.mindwtr.pilot

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test


class RowAgeTest {
    private fun row(ageLabel: String?) = JSONObject().put("id", "t1").put("title", "Paint").put("status", "someday").put("isFocusedToday", false)
        .put("laterToday", false).put("meta", JSONObject().put("parts", JSONArray()).put("canFocus", true)
            .put("swipe", JSONObject().put("target", "done").put("label", "Done").put("icon", "check"))
            .put("textDirection", "ltr").put("accessibilityLabel", "Paint").put("descriptionPreview", JSONObject.NULL)
            .put("ageLabel", ageLabel ?: JSONObject.NULL))

    @Test fun aRowShowsCoresAgeLabelOnlyWhereTheListShowsDetails() {
        val meta = row("3 weeks old").taskRow().meta
        assertEquals("3 weeks old", meta.shownAge(details = true))
        assertNull(meta.shownAge(details = false))
    }

    @Test fun aRowWithoutCoresAgeLabelShowsNoAge() {
        assertNull(row(null).taskRow().meta.shownAge(details = true))
    }
}
