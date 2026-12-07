package tech.dongdongbh.mindwtr.pilot

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class SearchFocusRequestTest {
    @Test fun reopeningAdvancesFocusRequestAndPreservesSearchFields() {
        val filters = JSONObject().put("status", "next")
        val initial = SearchState(query = "", filters = filters, saveRequestId = "req-1")

        val first = initial.reopened(1)
        val second = first.reopened(2)

        assertEquals(0, initial.focusRequest)
        assertEquals(1, first.focusRequest)
        assertEquals(2, second.focusRequest)
        assertEquals("", second.query)
        assertEquals("next", second.filters?.getString("status"))
        assertEquals("req-1", second.saveRequestId)
    }

    @Test fun serializedStateRestoresWithoutBreakingDefaults() {
        val reopened = SearchState(query = "milk", scrollIndex = 3, scrollOffset = 12).reopened(4)
        val restored = SearchState.restore(reopened.state().toString())

        assertEquals("milk", restored?.query)
        assertEquals(3, restored?.scrollIndex)
        assertEquals(12, restored?.scrollOffset)
        assertEquals(0, restored?.focusRequest)
    }
}
