package tech.dongdongbh.mindwtr.androidwidget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.ScrollView
import androidx.appcompat.app.AlertDialog
import androidx.core.graphics.ColorUtils
import androidx.test.core.app.ApplicationProvider
import java.io.File
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowToast

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class QuickCaptureActivityTest {
  private val context = ApplicationProvider.getApplicationContext<Context>()
  private val queue = File(context.filesDir, PendingCaptureWriter.DIRECTORY)

  @Before
  @After
  fun reset() {
    QuickCaptureAudioSessionStore.clearForTests()
    queue.deleteRecursively()
    WidgetPayloadStore.write(context, JSONObject().put("captureDestinations", captureDestinationCatalog()).toString())
  }

  private fun controller() = Robolectric.buildActivity(QuickCaptureActivity::class.java).also {
    it.get().setTheme(androidx.appcompat.R.style.Theme_AppCompat_DayNight_Dialog)
  }

  @Test
  fun savesLiteralDescriptionAndKeepsTitleAutofocus() {
    val host = controller().setup()
    val activity = host.get()
    val title = activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input)
    val description = activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description)
    assertTrue(title.hasFocus())
    title.setText("Call Alex")
    description.setText("  @home #literal\nKeep both lines  ")

    activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).performClick()

    val json = JSONObject(queue.listFiles { file -> file.extension == "json" }!!.single().readText())
    assertEquals("Call Alex", json.getString("title"))
    assertEquals("  @home #literal\nKeep both lines  ", json.getString("note"))
    assertTrue(activity.isFinishing)
    host.pause().stop().destroy()
  }

  @Test
  fun failedSaveAndProcessRecreationKeepBothFieldsForRetry() {
    val host = controller().setup()
    val activity = host.get()
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).setText("Keep title")
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).setText("  Keep\nnote  ")
    queue.writeText("Block queue directory creation")

    activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).performClick()
    assertFalse(activity.isFinishing)
    assertEquals("Keep title", activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).text.toString())
    assertEquals("  Keep\nnote  ", activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).text.toString())
    val saved = Bundle()
    host.saveInstanceState(saved).pause().stop().destroy()
    QuickCaptureAudioSessionStore.clearForTests()
    assertTrue(queue.delete())
    val restored = controller().create(saved).start().restoreInstanceState(saved).resume().visible()
    val recreated = restored.get()
    assertEquals("Keep title", recreated.findViewById<EditText>(R.id.mindwtr_quick_capture_input).text.toString())
    assertEquals("  Keep\nnote  ", recreated.findViewById<EditText>(R.id.mindwtr_quick_capture_description).text.toString())

    recreated.findViewById<Button>(R.id.mindwtr_quick_capture_save).performClick()
    val json = JSONObject(queue.listFiles { file -> file.extension == "json" }!!.single().readText())
    assertEquals("Keep title", json.getString("title"))
    assertEquals("  Keep\nnote  ", json.getString("note"))
    restored.pause().stop().destroy()
  }

  @Test
  fun shortWindowKeepsSaveVisibleWhileMultilineFieldsScroll() {
    val host = controller().setup()
    val activity = host.get()
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).setText("Title\n".repeat(6))
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).setText("Description\n".repeat(8))
    val scroll = activity.findViewById<ScrollView>(R.id.mindwtr_quick_capture_scroll)
    val save = activity.findViewById<Button>(R.id.mindwtr_quick_capture_save)
    val root = activity.findViewById<ViewGroup>(R.id.mindwtr_quick_capture_root)
    (root.parent as ViewGroup).removeView(root)
    root.measure(
      View.MeasureSpec.makeMeasureSpec(360, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(220, View.MeasureSpec.AT_MOST),
    )
    root.layout(0, 0, root.measuredWidth, root.measuredHeight)

    assertTrue(root.height in 1..220)
    assertTrue(scroll.height > 0)
    assertTrue(scroll.getChildAt(0).height > scroll.height)
    assertTrue(scroll.canScrollVertically(1))
    fun assertSaveInsideViewport() {
      val bounds = Rect()
      save.getDrawingRect(bounds)
      root.offsetDescendantRectToMyCoords(save, bounds)
      assertTrue(save.height > 0)
      assertEquals(save.height, bounds.height())
      assertTrue(Rect(0, 0, root.width, root.height).contains(bounds))
    }
    assertSaveInsideViewport()
    assertTrue(scroll.fullScroll(View.FOCUS_DOWN))
    assertSaveInsideViewport()
    host.pause().stop().destroy()
  }

  @Test
  fun titleOnlySaveRemainsAvailable() {
    val host = controller().setup()
    val activity = host.get()
    val save = activity.findViewById<Button>(R.id.mindwtr_quick_capture_save)
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).setText("Needs a title")
    assertFalse(save.isEnabled)
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).setText("")
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).setText("Title only")
    assertTrue(save.isEnabled)

    save.performClick()

    val json = JSONObject(queue.listFiles { file -> file.extension == "json" }!!.single().readText())
    assertEquals("Title only", json.getString("title"))
    assertFalse(json.has("note"))
    host.pause().stop().destroy()
  }

  private fun queued() = queue.listFiles { file -> file.extension == "json" }.orEmpty()
    .map { JSONObject(it.readText()) }.sortedBy { it.getString("createdAt") }

  private fun question() = ShadowDialog.getLatestDialog() as AlertDialog

  private fun saveLines(activity: QuickCaptureActivity, text: String, note: String = "") {
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).setText(text)
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).setText(note)
    activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).performClick()
  }

  @Test
  fun severalLinesAskFirstAndCancelKeepsTheText() {
    val host = controller().setup()
    val activity = host.get()
    saveLines(activity, "Buy milk\nCall Alex\n  \t")

    assertTrue(question().isShowing)
    assertEquals("Create 2 tasks?", question().findViewById<android.widget.TextView>(androidx.appcompat.R.id.alertTitle)!!.text.toString())
    assertTrue(queued().isEmpty())
    question().getButton(AlertDialog.BUTTON_NEGATIVE).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()
    assertFalse(activity.isFinishing)
    assertEquals("Buy milk\nCall Alex\n  \t", activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).text.toString())
    assertTrue(queued().isEmpty())
    host.pause().stop().destroy()
  }

  @Test
  fun createTasksSavesOneTaskForEachLineInOrderWithItsOwnDestination() {
    val host = controller().setup()
    val activity = host.get()
    saveLines(activity, "Buy milk !Personal\r\nCall Alex +New plan\nWrite report", "Same note")
    question().getButton(AlertDialog.BUTTON_POSITIVE).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()

    val saved = queued()
    assertEquals(listOf("Buy milk !Personal", "Call Alex +New plan", "Write report"), saved.map { it.getString("title") })
    assertEquals(listOf("Same note", "Same note", "Same note"), saved.map { it.getString("note") })
    assertEquals(listOf("area", "none", "none"), saved.map { it.getJSONObject("destination").getString("kind") })
    assertEquals("New plan", saved[1].getJSONObject("projectToCreate").getString("title"))
    assertFalse(saved[2].has("projectToCreate"))
    assertTrue(activity.isFinishing)
    host.pause().stop().destroy()
  }

  @Test
  fun createAsOneTaskKeepsTheFirstLineAsTitleAndTheRestAsDescription() {
    val host = controller().setup()
    val activity = host.get()
    saveLines(activity, "Plan trip\nBook hotel\n  Pack bags\nBuy tickets", "Typed note")
    question().getButton(AlertDialog.BUTTON_NEUTRAL).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()

    val json = queued().single()
    assertEquals("Plan trip", json.getString("title"))
    assertEquals("Typed note\nBook hotel\n  Pack bags\nBuy tickets", json.getString("note"))
    assertTrue(activity.isFinishing)
    host.pause().stop().destroy()
  }

  @Test
  fun aLongPasteKeepsEveryLine() {
    val lines = List(60) { "Line ${it + 1} of a long list that was pasted here" }
    val host = controller().setup()
    saveLines(host.get(), lines.joinToString("\n"))
    question().getButton(AlertDialog.BUTTON_POSITIVE).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()

    assertEquals(lines, queued().map { it.getString("title") })
    host.pause().stop().destroy()
  }

  @Test
  fun aLongFirstLineKeepsItsRestInTheDescriptionOfOneTask() {
    val words = List(600) { "word$it" }
    val host = controller().setup()
    saveLines(host.get(), words.joinToString(" ") + "\nSecond line")
    question().getButton(AlertDialog.BUTTON_NEUTRAL).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()

    val json = queued().single()
    val note = json.getString("note").lines()
    assertEquals(words, "${json.getString("title")} ${note.first()}".split(" "))
    assertEquals("Second line", note.last())
    host.pause().stop().destroy()
  }

  @Test(timeout = 60_000)
  fun aVeryLongTextStaysUsableAndNeverFillsTheSavedScreenState() {
    val host = controller().setup()
    val activity = host.get()
    val input = activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input)
    fun savedStateBytes() = Bundle().let { state ->
      host.saveInstanceState(state)
      android.os.Parcel.obtain().run { writeBundle(state); dataSize().also { recycle() } }
    }
    input.setText("Plan +New " + "word ".repeat(60_000))
    assertTrue(savedStateBytes() < 500_000)
    assertEquals(300_010, activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).text.length)
    input.setText("Short")
    val state = Bundle()
    host.saveInstanceState(state)
    assertTrue(state.toString().isNotEmpty() && savedStateBytes() > 0)
    activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).performClick()
    assertEquals("Short", queued().single().getString("title"))
    host.pause().stop().destroy()
  }

  private fun fromWidget(listId: String): org.robolectric.android.controller.ActivityController<QuickCaptureActivity> {
    WidgetListStore.write(context, 42, listId)
    val launch = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 42).putExtra(WidgetRenderer.EXTRA_KIND, WidgetKind.TASKS.name)
    return Robolectric.buildActivity(QuickCaptureActivity::class.java, launch).also {
      it.get().setTheme(androidx.appcompat.R.style.Theme_AppCompat_DayNight_Dialog)
    }
  }

  private fun pasteAndCreate(listId: String, edit: (String) -> String): List<String> {
    queue.deleteRecursively()
    val host = fromWidget(listId).setup()
    val input = host.get().findViewById<EditText>(R.id.mindwtr_quick_capture_input)
    saveLines(host.get(), edit(input.text.toString()))
    question().getButton(AlertDialog.BUTTON_POSITIVE).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()
    host.pause().stop().destroy()
    return queued().map { it.getString("title") }
  }

  @Test
  fun everyTaskOfSeveralLinesGetsTheListOfTheWidgetOnce() {
    val home = "${WidgetListStore.CONTEXT_PREFIX}@home"
    assertEquals(listOf("@home Buy milk", "@home Call Alex", "Write report @home"),
      pasteAndCreate(home) { it + "Buy milk\nCall Alex\nWrite report @home" })
    assertEquals(listOf("@home Buy milk", "@home Call Alex"), pasteAndCreate(home) { it + "\nBuy milk\nCall Alex" })
    assertEquals(listOf("#Büro Buy milk", "#Büro Call Alex"),
      pasteAndCreate("${WidgetListStore.TAG_PREFIX}#Büro") { it + "Buy milk\nCall Alex" })
    assertEquals(listOf("@\"at work\" Buy milk", "@\"at work\" Call Alex"),
      pasteAndCreate("${WidgetListStore.CONTEXT_PREFIX}@at work") { it + "Buy milk\nCall Alex" })
  }

  @Test
  fun aRemovedOrChangedListOfTheWidgetIsNotPutBack() {
    val home = "${WidgetListStore.CONTEXT_PREFIX}@home"
    assertEquals(listOf("Buy milk", "Call Alex"), pasteAndCreate(home) { "Buy milk\nCall Alex" })
    assertEquals(listOf("@work Buy milk", "Call Alex"), pasteAndCreate(home) { "@work Buy milk\nCall Alex" })
    assertEquals(listOf("@homework Read", "Call Alex"), pasteAndCreate(home) { "@homework Read\nCall Alex" })
  }

  @Test
  fun oneTaskFromAWidgetNeverHasOnlyTheListAsTitle() {
    val host = fromWidget("${WidgetListStore.CONTEXT_PREFIX}@home").setup()
    saveLines(host.get(), "@home \nPlan trip\nBook hotel")
    question().getButton(AlertDialog.BUTTON_NEUTRAL).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()
    host.pause().stop().destroy()

    val json = queued().single()
    assertEquals("@home Plan trip" to "Book hotel", json.getString("title") to json.getString("note"))
  }

  @Test
  fun aLaterLineWithAProjectAsksForADestinationWhenTheWidgetAddsItsList() {
    val host = fromWidget("${WidgetListStore.CONTEXT_PREFIX}@home").setup()
    val activity = host.get()
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).setText("@home Buy milk\nCall Alex +New plan")

    assertFalse(activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).isEnabled)
    host.pause().stop().destroy()
  }

  @Test
  fun aTaskThatNeedsADestinationStaysOpenAsOneTask() {
    val host = controller().setup()
    val activity = host.get()
    saveLines(activity, "Call Alex\n+Trip\n@home\n/note: first\nsecond")
    question().getButton(AlertDialog.BUTTON_NEUTRAL).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()

    assertTrue(queued().isEmpty())
    assertFalse(activity.isFinishing)
    assertEquals("Call Alex +Trip @home", activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).text.toString())
    assertEquals("first\nsecond", activity.findViewById<EditText>(R.id.mindwtr_quick_capture_description).text.toString())
    assertFalse(activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).isEnabled)
    host.pause().stop().destroy()
  }

  @Test
  fun aFailedSaveOfSeveralLinesKeepsTheTextAndOneBlockOfTextNeverAsks() {
    val host = controller().setup()
    val activity = host.get()
    queue.deleteRecursively()
    queue.writeText("Block queue directory creation")
    saveLines(activity, "Buy milk\nCall Alex")
    question().getButton(AlertDialog.BUTTON_POSITIVE).performClick()
    org.robolectric.shadows.ShadowLooper.idleMainLooper()
    assertFalse(activity.isFinishing)
    assertEquals("Buy milk\nCall Alex", activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).text.toString())
    assertTrue(queue.delete())

    saveLines(activity, "First part\n\nSecond part")
    assertEquals(1, queued().size)
    assertTrue(activity.isFinishing)
    host.pause().stop().destroy()
  }

  private fun messageOfAFailedSave(quickCapture: JSONObject): String {
    WidgetPayloadStore.write(context, JSONObject().put("captureDestinations", captureDestinationCatalog()).put("quickCapture", quickCapture).toString())
    val host = controller().setup()
    val activity = host.get()
    queue.deleteRecursively()
    queue.writeText("Block queue directory creation")
    activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input).setText("Buy milk")
    activity.findViewById<Button>(R.id.mindwtr_quick_capture_save).performClick()
    host.pause().stop().destroy()
    QuickCaptureAudioSessionStore.clearForTests()
    return ShadowToast.getTextOfLatestToast()
  }

  @Test
  fun aFailedSaveSpeaksTheLanguageOfTheAppAndNeverShowsTheErrorOfTheSystem() {
    assertEquals("Die Aufgabe konnte nicht gespeichert werden.",
      messageOfAFailedSave(JSONObject().put("saveFailed", "Die Aufgabe konnte nicht gespeichert werden.")))
  }

  @Test
  fun aFailedSaveHasATextWhenTheSavedDataIsOlderThanTheApp() {
    assertEquals("Could not save the task.", messageOfAFailedSave(JSONObject().put("save", "Save")))
  }

  private fun choicesAt(fontScale: Float): List<Pair<Int, Int>> {
    RuntimeEnvironment.setFontScale(fontScale)
    val host = controller().setup().visible()
    val root = host.get().findViewById<View>(R.id.mindwtr_quick_capture_root)
    root.measure(View.MeasureSpec.makeMeasureSpec(360, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(900, View.MeasureSpec.AT_MOST))
    root.layout(0, 0, root.measuredWidth, root.measuredHeight)
    val places = listOf(R.id.mindwtr_quick_capture_status, R.id.mindwtr_quick_capture_destination)
      .map { host.get().findViewById<View>(it).let { button -> button.top to button.width } }
    host.pause().stop().destroy()
    return places
  }

  @Test
  fun statusAndDestinationStandBelowEachOtherWithLargeText() {
    val (status, destination) = choicesAt(1f)
    assertEquals(status.first, destination.first)
    val (largeStatus, largeDestination) = choicesAt(2f)
    assertTrue(largeDestination.first > largeStatus.first)
    assertTrue(largeDestination.second > destination.second)
  }

  private fun footerAt(fontScale: Float): Pair<Button, Button> {
    RuntimeEnvironment.setFontScale(fontScale)
    WidgetPayloadStore.write(context, JSONObject().put("captureDestinations", captureDestinationCatalog())
      .put("quickCapture", JSONObject().put("save", "Speichern").put("cancel", "Abbrechen")).toString())
    val activity = controller().setup().visible().get()
    val root = activity.findViewById<View>(R.id.mindwtr_quick_capture_root)
    repeat(2) {
      root.forceLayout()
      root.measure(View.MeasureSpec.makeMeasureSpec(324, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(900, View.MeasureSpec.AT_MOST))
      root.layout(0, 0, root.measuredWidth, root.measuredHeight)
      org.robolectric.shadows.ShadowLooper.idleMainLooper()
    }
    return activity.findViewById<Button>(R.id.mindwtr_quick_capture_cancel) to activity.findViewById(R.id.mindwtr_quick_capture_save)
  }

  @Test
  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun saveGoesBelowCancelBeforeItsWordBreaks() {
    val (cancel, save) = footerAt(1f)
    assertTrue(save.left > cancel.right - 1 && save.lineCount == 1)
    val (largeCancel, largeSave) = footerAt(2f)
    assertTrue(largeSave.top >= largeCancel.bottom)
    assertEquals(1, largeSave.lineCount)
  }

  @Test
  fun textButtonsAreReadableOnEveryBackground() {
    val darkBackground = 0xFF111827.toInt()
    val lightBackground = 0xFFF8FAFC.toInt()
    val blue = 0xFF2563EB.toInt()
    val readable = readableOn(darkBackground, blue, 0xFFF9FAFB.toInt())
    assertTrue(ColorUtils.calculateContrast(blue, darkBackground) < READABLE_CONTRAST)
    assertTrue(ColorUtils.calculateContrast(readable, darkBackground) >= READABLE_CONTRAST)
    assertEquals(blue, readableOn(lightBackground, blue, 0xFF0F172A.toInt()))
  }

  @Test
  fun aDarkThemeColorsTheTextButtonsReadably() {
    WidgetPayloadStore.write(context, JSONObject().put("captureDestinations", captureDestinationCatalog()).put("themeMode", "dark")
      .put("palette", JSONObject("""{"background":"#111827","card":"#1F2937","text":"#F9FAFB","mutedText":"#CBD5E1","accent":"#2563EB","onAccent":"#FFFFFF","border":"#374151","warning":"#F59E0B"}"""))
      .toString())
    val host = controller().setup()
    for (id in listOf(R.id.mindwtr_quick_capture_status, R.id.mindwtr_quick_capture_destination, R.id.mindwtr_quick_capture_contexts, R.id.mindwtr_quick_capture_cancel)) {
      val contrast = ColorUtils.calculateContrast(host.get().findViewById<Button>(id).currentTextColor, 0xFF111827.toInt())
      assertTrue("$contrast", contrast >= READABLE_CONTRAST)
    }
    host.pause().stop().destroy()
  }

  @Test
  @Config(sdk = [35], qualifiers = "night")
  fun theDarkSystemColorsKeepTheTextButtonsReadable() {
    val host = controller().setup()
    for (id in listOf(R.id.mindwtr_quick_capture_status, R.id.mindwtr_quick_capture_destination, R.id.mindwtr_quick_capture_contexts, R.id.mindwtr_quick_capture_cancel)) {
      val contrast = ColorUtils.calculateContrast(host.get().findViewById<Button>(id).currentTextColor, context.getColor(R.color.mindwtr_widget_background))
      assertTrue("$contrast", contrast >= READABLE_CONTRAST)
    }
    host.pause().stop().destroy()
  }
}
