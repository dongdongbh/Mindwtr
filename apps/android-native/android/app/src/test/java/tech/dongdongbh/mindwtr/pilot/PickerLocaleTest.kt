package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class PickerLocaleTest {
    @Test
    fun appLanguageReplacesTheDeviceLanguageAndKeepsItsRegion() {
        assertEquals("zh-Hans-US", appLocale("zh", Locale.US).toLanguageTag())
        assertEquals("zh-Hant-US", appLocale("zh-Hant", Locale.US).toLanguageTag())
        assertEquals("de-US", appLocale("de", Locale.US).toLanguageTag())
    }

    @Test
    fun deviceCalendarAndDigitsStay() {
        assertEquals("fa-US-u-ca-gregory-nu-latn", appLocale("fa", Locale.forLanguageTag("en-US-u-ca-gregory-nu-latn")).toLanguageTag())
    }

    @Test
    fun noAppLanguageKeepsTheDeviceLocale() {
        assertEquals(Locale.GERMANY, appLocale(null, Locale.GERMANY))
        assertEquals(Locale.GERMANY, appLocale("", Locale.GERMANY))
    }
}
