package tech.dongdongbh.mindwtr.pilot

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.TextRange


internal class FieldFocus(var field: String? = null, var start: Int = 0, var end: Int = 0) {
    fun selection(length: Int) = TextRange(start.coerceIn(0, length), end.coerceIn(0, length))

    fun left(id: String) {
        if (field == id) field = null
    }

    companion object {
        val Saver = listSaver<FieldFocus, String>({ listOf(it.field.orEmpty(), it.start.toString(), it.end.toString()) },
            { FieldFocus(it[0].ifEmpty { null }, it[1].toInt(), it[2].toInt()) })
    }
}

internal val LocalFieldFocus = compositionLocalOf<FieldFocus?> { null }


@Composable
internal fun KeepsFieldFocus(content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalFieldFocus provides rememberSaveable(saver = FieldFocus.Saver) { FieldFocus() }, content = content)


@Composable
internal fun Modifier.keepsFocus(id: String?, enabled: Boolean, focus: FocusRequester, selection: TextRange = TextRange.Zero, length: Int = 0,
                                 select: (TextRange) -> Unit = {}): Modifier {
    val kept = LocalFieldFocus.current
    if (kept == null || id == null) return focusRequester(focus)
    var focused by remember { mutableStateOf(false) }
    var held by remember { mutableStateOf(false) }
    var owed by remember { mutableStateOf(kept.field == id) }
    val ready = enabled && LocalWindowInfo.current.isWindowFocused
    LaunchedEffect(ready, owed) {
        if (!owed || !ready) return@LaunchedEffect
        owed = false
        select(kept.selection(length))
        runCatching { focus.requestFocus() }
    }
    LaunchedEffect(focused) {
        if (!focused && held) kept.left(id)
        held = focused
    }
    SideEffect { if (focused) { kept.start = selection.start; kept.end = selection.end } }
    return focusRequester(focus).onFocusChanged {
        if (it.isFocused) kept.field = id
        focused = it.isFocused
    }
}
