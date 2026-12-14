package tech.dongdongbh.mindwtr.pilot

import android.view.InputDevice
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test


class RailPlacementTest {
    private val mouse = InputDevice.SOURCE_MOUSE or InputDevice.SOURCE_KEYBOARD
    private val touchpad = InputDevice.SOURCE_MOUSE or InputDevice.SOURCE_TOUCHPAD

    @Test fun anExternalMouseOrTouchpadIsADesktopPointer() {
        assertTrue(isDesktopPointer(PointerDevice(mouse, external = true, virtual = false)))
        assertTrue(isDesktopPointer(PointerDevice(touchpad, external = true, virtual = false)))
        assertTrue(isDesktopPointer(PointerDevice(InputDevice.SOURCE_TOUCHPAD, external = true, virtual = false)))
    }

    @Test fun builtInVirtualAndTouchInputsAreNotDesktopPointers() {
        assertFalse(isDesktopPointer(PointerDevice(mouse, external = false, virtual = false)))
        assertFalse(isDesktopPointer(PointerDevice(mouse, external = true, virtual = true)))
        assertFalse(isDesktopPointer(PointerDevice(InputDevice.SOURCE_TOUCHSCREEN, external = true, virtual = false)))
        assertFalse(isDesktopPointer(PointerDevice(InputDevice.SOURCE_STYLUS or InputDevice.SOURCE_TOUCHSCREEN, external = true, virtual = false)))
        assertFalse(isDesktopPointer(PointerDevice(InputDevice.SOURCE_BLUETOOTH_STYLUS, external = true, virtual = false)))
        assertFalse(isDesktopPointer(PointerDevice(InputDevice.SOURCE_KEYBOARD, external = true, virtual = false)))
    }

    @Test fun aFloatingWindowSmallerThanTheDisplayIsADesktopWindow() {
        assertTrue(isDesktopWindow(true, 1000f, 700f, 1920f, 1080f))
        assertTrue(isDesktopWindow(true, 1856f, 1016f, 1920f, 1080f))
    }

    @Test fun fullScreenSplitScreenAndMaximizedWindowsAreNotDesktopWindows() {
        assertFalse(isDesktopWindow(false, 1280f, 800f, 1280f, 800f))
        assertFalse(isDesktopWindow(false, 1000f, 700f, 1920f, 1080f))
        assertFalse(isDesktopWindow(true, 636f, 800f, 1280f, 800f))
        assertFalse(isDesktopWindow(true, 636f, 752f, 1280f, 800f))
        assertFalse(isDesktopWindow(true, 1280f, 396f, 1280f, 800f))
        assertFalse(isDesktopWindow(true, 1920f, 1008f, 1920f, 1080f))
    }

    @Test fun eitherSignalPutsTheRailItemsAtTheTop() {
        assertFalse(RailPlacement(desktopWindow = false, desktopPointer = false).itemsAtTop)
        assertTrue(RailPlacement(desktopWindow = true, desktopPointer = false).itemsAtTop)
        assertTrue(RailPlacement(desktopWindow = false, desktopPointer = true).itemsAtTop)
        assertTrue(RailPlacement(desktopWindow = true, desktopPointer = true).itemsAtTop)
    }
}
