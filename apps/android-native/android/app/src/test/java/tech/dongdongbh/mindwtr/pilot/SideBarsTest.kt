package tech.dongdongbh.mindwtr.pilot

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.assertEquals
import org.junit.Test

class SideBarsTest {
    private val density = Density(2f)

    private fun room(width: Int, navigation: WindowInsets, placed: Boolean = false, direction: LayoutDirection = LayoutDirection.Ltr): IntRange {
        val bars = sideBars(navigation, placed)
        return bars.getLeft(density, direction)..width - bars.getRight(density, direction)
    }

    @Test fun aWindowOverTheScreenEndsBesideTheButtonsAtEitherSide() {
        for (direction in LayoutDirection.entries) {
            assertEquals(0..1424, room(1520, WindowInsets(right = 96), direction = direction))
            assertEquals(96..1520, room(1520, WindowInsets(left = 96), direction = direction))
        }
    }

    @Test fun buttonsAtTheBottomChangeNothing() {
        val navigation = WindowInsets(bottom = 96)
        assertEquals(0..720, room(720, navigation))
        assertEquals(0, sideBars(navigation, placed = false).getBottom(density))
    }

    @Test fun aWindowThatAlreadyHasItsPlaceIsNotMovedAgain() {
        assertEquals(0..1520, room(1520, WindowInsets(right = 96), placed = true))
    }
}
