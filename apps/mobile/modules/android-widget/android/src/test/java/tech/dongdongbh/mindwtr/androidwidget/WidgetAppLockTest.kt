package tech.dongdongbh.mindwtr.androidwidget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ListView
import android.widget.Spinner
import androidx.test.core.app.ApplicationProvider
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WidgetAppLockTest {
  private val context = ApplicationProvider.getApplicationContext<Context>()
  private val queue = File(context.filesDir, PendingCaptureWriter.DIRECTORY)
  private val locked = JSONObject().put("appLocked", true).put("headerTitle", "Mindwtr").put("dateLabel", "").put("subtitle", "")
    .put("inboxLabel", "Inbox").put("inboxCount", 0).put("emptyMessage", "Mindwtr is locked").toString()
  private val open = JSONObject().put("items", JSONArray().put(JSONObject().put("id", "t1").put("title", "Call Alex")
    .put("openUri", "mindwtr:///open?task=t1"))).toString()

  @Before
  @After
  fun reset() {
    QuickCaptureAudioSessionStore.clearForTests()
    queue.deleteRecursively()
    context.getSharedPreferences(WidgetPayloadStore.PREFS_NAME, Context.MODE_PRIVATE).edit().clear().commit()
    WidgetListStore.write(context, 42, WidgetListStore.DEFAULT_LIST)
  }

  @Test
  fun aLockedWidgetShowsOnlyTheLockMessageForEveryChosenList() {
    val payload = WidgetPayload.parse(locked)!!
    for (listId in listOf("focus", "inbox", "context:@therapy", "tag:#therapy", "filter:f1", "project:p1",
      WidgetListStore.withGrouping("context:@therapy", "project"))) {
      val chrome = WidgetRenderer.tasksChrome(payload, listId)
      assertEquals(listId, "Mindwtr", chrome.title)
      assertNull(listId, chrome.subtitle)
      assertEquals(listId, "Mindwtr is locked", chrome.emptyMessage)
      assertTrue(listId, chrome.isEmpty)
      assertEquals(listId, "Mindwtr", WidgetRenderer.tasksHeaderActions(payload, listId, 42).chooserContentDescription)
    }
    val compact = WidgetRenderer.compactChrome(payload)
    assertEquals("Mindwtr", compact.title)
    assertEquals("", compact.subtitle)
    assertEquals("Mindwtr is locked", compact.emptyMessage)
  }

  @Test
  fun aCaptureDoesNotPutTheInboxCountBackOnALockedWidget() {
    assertNull(WidgetPayloadStore.incrementInboxCount(locked))
  }

  private fun tap(uri: String) = Robolectric.buildActivity(WidgetTapActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(uri))).create().get()

  @Test
  fun aTapOnAnOldRowOpensTheAppAndChangesNothing() {
    WidgetPayloadStore.write(context, locked)
    for (uri in listOf(WidgetTapActivity.checkoffUri("t1"), WidgetTapActivity.peekUri("t1"))) {
      val next = shadowOf(tap(uri)).nextStartedActivity
      assertEquals("${context.packageName}.MainActivity", next.component?.className)
      assertTrue(CheckoffStore.pending(context).isEmpty())
    }
  }

  @Test
  fun aTaskWindowLeftOpenCannotCompleteTheTaskAfterTheLockIsTurnedOn() {
    WidgetPayloadStore.write(context, open)
    val host = Robolectric.buildActivity(TaskPeekActivity::class.java, Intent().putExtra(TaskPeekActivity.EXTRA_TASK_ID, "t1"))
    host.get().setTheme(androidx.appcompat.R.style.Theme_AppCompat_DayNight_Dialog)
    host.setup()
    WidgetPayloadStore.write(context, locked)
    host.get().findViewById<Button>(R.id.mindwtr_task_peek_complete).performClick()
    assertEquals("${context.packageName}.MainActivity", shadowOf(host.get()).nextStartedActivity?.component?.className)
    assertTrue(CheckoffStore.pending(context).isEmpty())
    assertTrue(host.get().isFinishing)
  }

  @Test
  fun quickCaptureStillSavesWithoutSuggestionsOrTheNameOfTheChosenList() {
    WidgetPayloadStore.write(context, locked)
    WidgetListStore.write(context, 42, "context:@therapy")
    val launch = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 42).putExtra(WidgetRenderer.EXTRA_KIND, WidgetKind.TASKS.name)
    val host = Robolectric.buildActivity(QuickCaptureActivity::class.java, launch)
    host.get().setTheme(androidx.appcompat.R.style.Theme_AppCompat_DayNight_Dialog)
    val activity = host.setup().get()
    val input = activity.findViewById<EditText>(R.id.mindwtr_quick_capture_input)
    val save = activity.findViewById<Button>(R.id.mindwtr_quick_capture_save)
    assertEquals("", input.text.toString())
    assertEquals(View.GONE, activity.findViewById<View>(R.id.mindwtr_quick_capture_destination).visibility)
    assertEquals(View.GONE, activity.findViewById<View>(R.id.mindwtr_quick_capture_contexts).visibility)

    input.setText("Buy paint +Garden @home")
    assertTrue(save.isEnabled)
    save.performClick()

    val json = JSONObject(queue.listFiles { file -> file.extension == "json" }!!.single().readText())
    assertEquals("Buy paint +Garden @home", json.getString("title"))
    assertFalse(json.has("destination"))
    assertFalse(json.has("projectToCreate"))
    assertTrue(activity.isFinishing)
  }

  private fun picker(dropdown: Boolean): WidgetConfigureActivity {
    shadowOf(AppWidgetManager.getInstance(context)).addBoundWidget(42, AppWidgetProviderInfo().apply {
      provider = ComponentName(context.packageName, "TasksWidgetProvider")
    })
    val host = Robolectric.buildActivity(WidgetConfigureActivity::class.java, Intent(context, WidgetConfigureActivity::class.java)
      .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 42).putExtra(WidgetConfigureActivity.EXTRA_DROPDOWN, dropdown))
    host.get().setTheme(androidx.appcompat.R.style.Theme_AppCompat)
    return host.create().get()
  }

  private fun pick(activity: WidgetConfigureActivity, listId: String) {
    val list = activity.findViewById<ListView>(R.id.mindwtr_widget_configure_lists)
    val adapter = list.adapter as WidgetConfigureActivity.ChooserAdapter
    adapter.pick((0 until adapter.count).single { adapter.getItem(it).first == listId })
  }

  @Test
  fun aTapOnTheTitleOfALockedWidgetOpensTheAppAndKeepsTheChosenList() {
    WidgetPayloadStore.write(context, locked)
    WidgetListStore.write(context, 42, "context:@therapy")
    val activity = picker(dropdown = true)
    assertTrue(activity.isFinishing)
    assertEquals("${context.packageName}.MainActivity", shadowOf(activity).nextStartedActivity?.component?.className)
    assertEquals("context:@therapy", WidgetListStore.read(context, 42))
  }

  @Test
  fun theSettingsOfALockedWidgetChangeItsBackgroundAndKeepTheChosenList() {
    WidgetPayloadStore.write(context, locked)
    val chosen = WidgetListStore.withGrouping("context:@therapy", "project")
    WidgetListStore.write(context, 42, chosen)
    val activity = picker(dropdown = false)
    for (id in listOf(R.id.mindwtr_widget_configure_lists, R.id.mindwtr_widget_configure_search, R.id.mindwtr_widget_configure_grouping_row,
      R.id.mindwtr_widget_configure_available)) assertFalse(activity.findViewById<View>(id).visibility == View.VISIBLE)
    pick(activity, "inbox")
    activity.findViewById<Spinner>(R.id.mindwtr_widget_configure_background).setSelection(WidgetBackground.DARK_TEXT.ordinal)
    ShadowLooper.idleMainLooper()
    activity.findViewById<Button>(R.id.mindwtr_widget_configure_ok).performClick()
    assertEquals(chosen, WidgetListStore.read(context, 42))
    assertEquals(WidgetBackground.DARK_TEXT, WidgetListStore.background(context, 42))
    assertTrue(activity.isFinishing)
  }

  @Test
  fun aListPickerLeftOpenCannotReplaceTheChosenListAfterTheLockIsTurnedOn() {
    for (dropdown in listOf(true, false)) {
      WidgetPayloadStore.write(context, open)
      WidgetListStore.write(context, 42, "context:@therapy")
      val activity = picker(dropdown)
      WidgetPayloadStore.write(context, locked)
      pick(activity, "inbox")
      if (!dropdown) activity.findViewById<Button>(R.id.mindwtr_widget_configure_ok).performClick()
      assertEquals("dropdown=$dropdown", "context:@therapy", WidgetListStore.read(context, 42))
    }
  }
}
