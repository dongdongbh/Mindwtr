package tech.dongdongbh.mindwtr.pilot

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.res.Configuration
import android.text.format.DateFormat
import android.util.Log
import android.view.ContextThemeWrapper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import tech.dongdongbh.mindwtr.pilot.core.CoreHost
import java.util.Locale


object AppClock {
    var is24Hour by mutableStateOf<Boolean?>(null)
        private set
    internal var jalali by mutableStateOf<JalaliNames?>(null)
        private set

    fun load(runtime: CoreHost) {
        runCatching { runtime.clockFormat().let { reply -> reply to JalaliNames.of(reply.optJSONObject("jalali")) } }
            .onSuccess { (reply, names) ->
                is24Hour = reply.opt("is24Hour") as? Boolean
                jalali = names
            }
            .onFailure { Log.w(CoreHost.TAG, "Native Android clock format not read ${failureForLog(it)}") }
    }
}


object PhoneLocale {
    @Volatile private var app: Context? = null

    fun install(context: Context) { app = context.applicationContext }

    fun tag(): String {
        val device = Locale.getDefault()
        return app?.let { phoneLocaleTag(device, DateFormat.is24HourFormat(it)) } ?: device.toLanguageTag()
    }
}


internal fun phoneLocaleTag(device: Locale, is24Hour: Boolean): String =
    runCatching { Locale.Builder().setLocale(device).setUnicodeLocaleKeyword("hc", if (is24Hour) "h23" else "h12").build().toLanguageTag() }
        .getOrElse { device.toLanguageTag() }


internal fun appLocale(language: String?, device: Locale = Locale.getDefault()): Locale {
    val app = Locale.forLanguageTag(if (language == "zh") "zh-Hans" else language.orEmpty())
    if (app.language.isEmpty()) return device
    return runCatching { Locale.Builder().setLocale(device).setLanguage(app.language).setScript(app.script).build() }
        .getOrElse { app }
}


internal fun systemDialogContext(context: Context, dark: Boolean): Context {
    val themed = ContextThemeWrapper(context, if (dark) android.R.style.Theme_Material_NoActionBar else android.R.style.Theme_Material_Light_NoActionBar)
    themed.applyOverrideConfiguration(Configuration().apply { setLocale(appLocale(Labels.language)) })
    return themed
}


internal fun appDatePickerDialog(context: Context, dark: Boolean): DatePickerDialog {
    val dialogContext = systemDialogContext(context, dark)
    return DatePickerDialog(dialogContext).apply { datePicker.dispatchConfigurationChanged(dialogContext.resources.configuration) }
}


internal fun appTimePickerDialog(context: Context, dark: Boolean, hour: Int, minute: Int, is24Hour: Boolean?, picked: (Int, Int) -> Unit) =
    TimePickerDialog(systemDialogContext(context, dark), { _, h, m -> picked(h, m) }, hour, minute,
        is24Hour ?: AppClock.is24Hour ?: DateFormat.is24HourFormat(context))
