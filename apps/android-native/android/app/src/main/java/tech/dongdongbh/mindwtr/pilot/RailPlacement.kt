package tech.dongdongbh.mindwtr.pilot

import android.app.Activity
import android.content.Context
import android.hardware.input.InputManager
import android.os.Build
import android.view.InputDevice
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.window.layout.WindowMetricsCalculator
import org.json.JSONObject


const val DESKTOP_WINDOW_MIN_GAP = 64f

data class PointerDevice(val sources: Int, val external: Boolean, val virtual: Boolean)

data class RailPlacement(val desktopWindow: Boolean, val desktopPointer: Boolean) {
    val itemsAtTop: Boolean get() = desktopWindow || desktopPointer
}


private fun Int.has(source: Int) = (this and source) == source

fun isDesktopPointer(device: PointerDevice) =
    device.external && !device.virtual && (device.sources.has(InputDevice.SOURCE_MOUSE) || device.sources.has(InputDevice.SOURCE_TOUCHPAD))

fun isDesktopWindow(multiWindow: Boolean, width: Float, height: Float, displayWidth: Float, displayHeight: Float) =
    multiWindow && width <= displayWidth - DESKTOP_WINDOW_MIN_GAP && height <= displayHeight - DESKTOP_WINDOW_MIN_GAP


private fun InputManager.pointerDevices() = inputDeviceIds.toList().mapNotNull { id -> getInputDevice(id) }.map {
    PointerDevice(it.sources, Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && it.isExternal, it.isVirtual)
}

private fun Activity.desktopWindow(): Boolean {
    val calculator = WindowMetricsCalculator.getOrCreate()
    val density = resources.displayMetrics.density
    val window = calculator.computeCurrentWindowMetrics(this).bounds
    val display = calculator.computeMaximumWindowMetrics(this).bounds
    return isDesktopWindow(isInMultiWindowMode, window.width() / density, window.height() / density, display.width() / density, display.height() / density)
}

@Composable
private fun rememberDesktopPointer(context: Context): Boolean {
    val input = remember(context) { context.getSystemService(InputManager::class.java) } ?: return false
    var attached by remember(input) { mutableStateOf(input.pointerDevices().any(::isDesktopPointer)) }
    DisposableEffect(input) {
        val listener = object : InputManager.InputDeviceListener {
            private fun refresh() { attached = input.pointerDevices().any(::isDesktopPointer) }
            override fun onInputDeviceAdded(deviceId: Int) = refresh()
            override fun onInputDeviceRemoved(deviceId: Int) = refresh()
            override fun onInputDeviceChanged(deviceId: Int) = refresh()
        }
        input.registerInputDeviceListener(listener, null)
        onDispose { input.unregisterInputDeviceListener(listener) }
    }
    return attached
}

@Composable
fun rememberRailPlacement(): RailPlacement {
    val context = LocalContext.current
    val activity = context as? Activity
    val size = LocalWindowInfo.current.containerSize
    val configuration = LocalConfiguration.current
    val window = remember(activity, size, configuration) { activity?.desktopWindow() ?: false }
    return RailPlacement(window, rememberDesktopPointer(context))
}


private var loggedRailPlacement: RailPlacement? = null

fun logRailPlacement(model: InboxViewModel, placement: RailPlacement) {
    if (placement == loggedRailPlacement) return
    loggedRailPlacement = placement
    model.anyTime({ it.logLine("Native Android rail placement chosen releaseCheck=v1.4.1/android-desktop-rail", JSONObject()
        .put("releaseCheck", "v1.4.1/android-desktop-rail").put("itemsAtTop", placement.itemsAtTop)
        .put("desktopWindow", placement.desktopWindow).put("desktopPointer", placement.desktopPointer)) }, {})
}
