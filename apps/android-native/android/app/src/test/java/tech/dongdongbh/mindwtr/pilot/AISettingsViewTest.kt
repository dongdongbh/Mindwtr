package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test


class AISettingsViewTest {
    private fun view(baseUrl: Any) = JSONObject()
        .put("assistant", JSONObject()
            .put("model", JSONObject().put("value", "gpt-6-luna"))
            .put("copilotModel", JSONObject().put("value", "gpt-6-luna"))
            .put("panel", JSONObject().put("kind", "openai").put("baseUrl", baseUrl).put("extraBody", JSONObject.NULL)))
        .put("speech", JSONObject()
            .put("model", JSONObject().put("value", "whisper-1"))
            .put("baseUrl", JSONObject.NULL)
            .put("language", JSONObject().put("value", "")))

    @Test fun officialOpenAIShowsNoBaseUrlText() {
        assertEquals(setOf("model", "copilotModel", "speechModel", "speechLanguage"), aiShownTexts(view(JSONObject.NULL)).keys)
    }

    @Test fun openAICompatibleShowsItsBaseUrl() {
        assertEquals("http://10.0.0.5:11434/v1", aiShownTexts(view(JSONObject().put("value", "http://10.0.0.5:11434/v1")))["baseUrl"])
    }
}
