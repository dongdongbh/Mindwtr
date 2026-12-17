package tech.dongdongbh.mindwtr.pilot

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.os.Build
import androidx.compose.ui.ComposeUiFlags
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.core.content.ContextCompat
import java.util.concurrent.TimeUnit
import tech.dongdongbh.mindwtr.androidwidget.CaptureSyncHeadlessService
import tech.dongdongbh.mindwtr.androidwidget.WidgetRenderer


class MindwtrApplication : Application() {
    private var wallpaperTones = emptyList<Int>()

    @OptIn(ExperimentalComposeUiApi::class)
    override fun onCreate() {
        ComposeUiFlags.isSemanticAutofillEnabled = false
        super.onCreate()
        PhoneLocale.install(this)
        wallpaperTones = wallpaperTones()

        CaptureSyncHeadlessService.install(this,
            queued = { context -> CoreWork.enqueue(context, CoreJob.INGEST).result.get(DURABLE_WAIT_SECONDS, TimeUnit.SECONDS) },
            widgetRefresh = { context -> CoreWork.enqueue(context, CoreJob.WIDGET_REFRESH).result.get(DURABLE_WAIT_SECONDS, TimeUnit.SECONDS) })

        runCatching { CoreWork.cancelRnSync(this) }


        Thread({ PersistentCapture.restoreAtProcessStart(this) }, "mindwtr-capture-repin").start()
        if (BuildConfig.BUILD_TYPE.startsWith("benchmark")) registerBenchmarkMemoryProbe()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val tones = wallpaperTones()
        if (tones == wallpaperTones) return
        wallpaperTones = tones
        Thread({ runCatching { WidgetRenderer.refreshAll(this) } }, "mindwtr-wallpaper-widgets").start()
    }

    private fun wallpaperTones(): List<Int> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        listOf(android.R.color.system_accent1_600, android.R.color.system_accent1_200, android.R.color.system_neutral1_50, android.R.color.system_neutral1_900).map(::getColor)
    } else emptyList()

    private fun registerBenchmarkMemoryProbe() {
        val probe = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                Thread(ProcessCoreHost::benchmarkMemoryProbe, "mindwtr-memory-probe").start()
            }
        }
        ContextCompat.registerReceiver(this, probe, IntentFilter(BENCHMARK_MEMORY_PROBE), ContextCompat.RECEIVER_EXPORTED)
    }

    private companion object {
        const val DURABLE_WAIT_SECONDS = 10L
        const val BENCHMARK_MEMORY_PROBE = "tech.dongdongbh.mindwtr.BENCHMARK_MEMORY_PROBE"
    }
}
