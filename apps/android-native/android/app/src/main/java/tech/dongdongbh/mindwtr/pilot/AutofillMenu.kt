package tech.dongdongbh.mindwtr.pilot

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.text.contextmenu.data.TextContextMenuComponent
import androidx.compose.foundation.text.contextmenu.data.TextContextMenuKeys
import androidx.compose.foundation.text.contextmenu.modifier.filterTextContextMenuComponents
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

private val keepsAutofillOut: (TextContextMenuComponent) -> Boolean = { it.key !== TextContextMenuKeys.AutofillKey }

fun Modifier.withoutAutofillMenuItem(): Modifier = filterTextContextMenuComponents(keepsAutofillOut)

@Composable
fun WithoutAutofillMenuItem(content: @Composable () -> Unit) =
    Box(Modifier.withoutAutofillMenuItem(), propagateMinConstraints = true) { content() }

@Composable
fun MindwtrDialog(onDismissRequest: () -> Unit, properties: DialogProperties = DialogProperties(), content: @Composable () -> Unit) =
    Dialog(onDismissRequest, properties) { WithoutAutofillMenuItem(content) }
