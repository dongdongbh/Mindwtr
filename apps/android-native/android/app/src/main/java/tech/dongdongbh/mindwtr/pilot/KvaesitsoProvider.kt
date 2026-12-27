package tech.dongdongbh.mindwtr.pilot

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.MatrixCursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import tech.dongdongbh.mindwtr.pilot.core.MindwtrAppSearchIndex

private const val launcher = "de.mm20.launcher2.release"
private fun Context.preferences() = getSharedPreferences("kvaesitso", Context.MODE_PRIVATE)

internal fun canSearch(caller: String?, home: String?, enabled: Boolean) =
  enabled && caller == launcher && home == caller

internal fun launcherQuery(raw: String?): String? = raw?.trim()?.takeIf { it.length in 2..100 }
  ?.split(Regex("[^\\p{L}\\p{N}]+"))?.filter { it.isNotEmpty() }
  ?.joinToString(" ") { "title:$it" }?.ifBlank { null }

class KvaesitsoSettings : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val enabled = preferences().getBoolean("enabled", false)
    val dialog = AlertDialog.Builder(this)
      .setTitle("Mindwtr search in Kvaesitso")
      .setMessage("Allow Kvaesitso as your default launcher to read indexed task and project titles and links on this device. Requires Android 12 and Expose to system search in Mindwtr.")
      .setNegativeButton(android.R.string.cancel, null)
      .setPositiveButton(if (enabled) "Disable" else "Allow") { _, _ ->
        preferences().edit().putBoolean("enabled", !enabled).apply()
      }
      .setOnDismissListener { finish() }
      .show()
    dialog.getButton(AlertDialog.BUTTON_POSITIVE).filterTouchesWhenObscured = true
  }
}

class KvaesitsoProvider : ContentProvider() {
  override fun onCreate() = true

  private fun allowed(app: Context): Boolean {
    val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
    return canSearch(callingPackage, home.resolveActivity(app.packageManager)?.packageName,
      MindwtrAppSearchIndex.isSupported() && app.preferences().getBoolean("enabled", false))
  }

  override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
    val app = context ?: return null
    return when (method) {
      "getType" -> Bundle().apply { putString("type", "FileSearch") }
      "getConfig" -> Bundle().apply { putString("storageStrategy", "StoreReference") }
      "getState" -> Bundle().apply {
        if (allowed(app)) putString("type", "Ready")
        else {
          putString("type", "SetupRequired")
          putParcelable("setupActivity", PendingIntent.getActivity(app, 0,
            Intent(app, KvaesitsoSettings::class.java), PendingIntent.FLAG_IMMUTABLE))
        }
      }
      else -> null
    }
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
    selectionArgs: Array<out String>?, sortOrder: String?): MatrixCursor {
    val cursor = MatrixCursor(arrayOf("id", "display_name", "uri", "mime_type", "size", "path",
      "is_directory", "owner", "thumbnail_uri", "meta_title", "meta_artist", "meta_album",
      "meta_duration", "meta_year", "meta_date", "meta_width", "meta_height", "meta_location",
      "meta_app_name", "meta_app_package_name"))
    val app = context ?: return cursor
    if (!allowed(app)) return cursor
    val parts = uri.pathSegments
    val query = if (parts == listOf("search")) launcherQuery(uri.getQueryParameter("query")) else null
    val id = if (parts.size == 2 && parts.first() == "root") parts.last() else null
    if (query == null && id == null) return cursor
    val identity = Binder.clearCallingIdentity()
    try {
      for (doc in MindwtrAppSearchIndex.launcherResults(app, query, id)) {
        cursor.newRow().add("id", doc.id).add("display_name", doc.title).add("uri", doc.deepLink)
          .add("mime_type", "application/vnd.mindwtr." + doc.kind).add("path", "Mindwtr / " + doc.kind)
          .add("is_directory", 0)
      }
    } catch (_: Exception) {
      return cursor
    } finally {
      Binder.restoreCallingIdentity(identity)
    }
    return cursor
  }

  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
