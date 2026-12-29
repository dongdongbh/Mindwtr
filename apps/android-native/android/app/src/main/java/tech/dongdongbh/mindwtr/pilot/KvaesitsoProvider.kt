package tech.dongdongbh.mindwtr.pilot

import android.app.PendingIntent
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.provider.Settings
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import java.net.URLEncoder
import java.security.MessageDigest
import org.json.JSONObject
import tech.dongdongbh.mindwtr.androidwidget.WidgetPayloadStore
import tech.dongdongbh.mindwtr.pilot.core.AppSearchIndexNotFilled
import tech.dongdongbh.mindwtr.pilot.core.CoreHost
import tech.dongdongbh.mindwtr.pilot.core.MindwtrAppSearchDoc
import tech.dongdongbh.mindwtr.pilot.core.MindwtrAppSearchIndex
import tech.dongdongbh.mindwtr.pilot.core.RnKeyValue

private const val launcher = "de.mm20.launcher2.release"
private const val requestPermission = "de.mm20.launcher2.plugin.REQUEST_PERMISSION"
private fun Context.preferences() = getSharedPreferences("kvaesitso", Context.MODE_PRIVATE)

private fun launcherCertificate(app: Context): String? {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
  val signer = runCatching { app.packageManager.getPackageInfo(launcher, PackageManager.GET_SIGNING_CERTIFICATES) }.getOrNull()
    ?.signingInfo?.apkContentsSigners?.singleOrNull() ?: return null
  return Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(signer.toByteArray()), Base64.NO_WRAP)
}

private fun launcherIsSignedWith(app: Context, certificate: String) = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
  app.packageManager.hasSigningCertificate(launcher, Base64.decode(certificate, Base64.NO_WRAP), PackageManager.CERT_INPUT_SHA256)

internal fun isAllowed(enabled: Boolean, certificate: String?, launcherIsSignedWith: (String) -> Boolean) =
  enabled && certificate != null && launcherIsSignedWith(certificate)

private fun isAllowed(app: Context) =
  isAllowed(app.preferences().getBoolean("enabled", false), app.preferences().getString("certificate", null)) { launcherIsSignedWith(app, it) }

internal fun hasAccess(caller: String?, allowed: Boolean, supported: Boolean) =
  supported && allowed && caller == launcher

internal fun canSearch(caller: String?, home: String?, allowed: Boolean, supported: Boolean) =
  hasAccess(caller, allowed, supported) && home == caller

internal fun launcherSetupMessage(isHome: Boolean, exposed: Boolean, appLocked: Boolean?): Int? = when {
  !isHome -> R.string.kvaesitso_home_first
  !exposed -> R.string.kvaesitso_expose_first
  appLocked == true -> R.string.kvaesitso_app_lock_on
  else -> null
}

internal fun launcherQuery(raw: String?): String? = raw?.trim()?.takeIf { it.length in 2..100 }
  ?.split(Regex("[^\\p{L}\\p{M}\\p{N}]+"))?.filter { it.isNotEmpty() }
  ?.joinToString(" ") { "title:$it" }?.ifBlank { null }

internal fun untitledItem(id: String, scheme: String): MindwtrAppSearchDoc? {
  val kind = id.substringBefore(':')
  val item = id.substringAfter(':', "")
  if (kind !in setOf("task", "project") || item.isEmpty()) return null
  return MindwtrAppSearchDoc(id, kind, "", null, null, null, "$scheme://open?$kind=${URLEncoder.encode(item, "UTF-8").replace("+", "%20")}")
}

internal fun launcherAnswer(allowed: Boolean, appLocked: Boolean?, path: List<String>, search: String?, savedId: String?, scheme: String,
  find: (title: String?, id: String?) -> List<MindwtrAppSearchDoc>): List<MindwtrAppSearchDoc>? {
  if (!allowed) return null
  val title = if (path == listOf("search")) launcherQuery(search) else null
  val id = when {
    path.size == 2 && path.first() == "root" -> path.last()
    path == listOf("refresh") -> savedId
    else -> null
  }
  if (title == null && id == null) return if (path == listOf("refresh")) null else emptyList()
  return runCatching { if (appLocked == false) find(title, id) else throw AppSearchIndexNotFilled() }.getOrElse { failure ->
    if (id != null && (path.first() == "root" || failure is AppSearchIndexNotFilled)) listOfNotNull(untitledItem(id, scheme)) else null
  }
}

@Synchronized
private fun countAnswer(app: Context, found: Int) {
  val stored = app.preferences()
  stored.edit().putInt("count", stored.getInt("count", 0) + 1).putInt("found", stored.getInt("found", 0) + found).apply()
}

@Synchronized
private fun takeAnswerCounts(app: Context): Pair<Int, Int> {
  val stored = app.preferences()
  val counts = stored.getInt("count", 0) to stored.getInt("found", 0)
  stored.edit().remove("count").remove("found").apply()
  return counts
}

internal fun logLauncherAnswers(app: Context, runtime: CoreHost) {
  val (count, found) = takeAnswerCounts(app)
  if (count == 0) return
  runtime.logLine("Native Android launcher search answered releaseCheck=v1.4.2/kvaesitso-search",
    JSONObject().put("releaseCheck", "v1.4.2/kvaesitso-search").put("count", count).put("found", found))
}

class KvaesitsoSettings : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (intent.action == requestPermission && callingPackage != launcher) return finish()
    val allowed = isAllowed(this)
    val buttons = listOf(
      AlertButton(getString(android.R.string.cancel), "cancel") { finish() },
      AlertButton(getString(if (allowed) R.string.kvaesitso_turn_off else R.string.kvaesitso_allow), "default") {
        val certificate = if (allowed) null else launcherCertificate(this)
        preferences().edit().putBoolean("enabled", certificate != null).putString("certificate", certificate).apply()
        if (certificate != null) setResult(RESULT_OK)
        finish()
      },
    )
    setContent {
      MindwtrTheme(null) {
        CompositionLocalProvider(LocalAlertIgnoresCoveredTaps provides true) {
          ThemedAlert(getString(R.string.kvaesitso_title), getString(R.string.kvaesitso_message), buttons) { finish() }
        }
      }
    }
  }
}

class KvaesitsoProvider : ContentProvider() {
  override fun onCreate() = true

  private fun home(app: Context) =
    Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).resolveActivity(app.packageManager)?.packageName

  private fun <T> asMindwtr(work: () -> T): T {
    val identity = Binder.clearCallingIdentity()
    try {
      return work()
    } finally {
      Binder.restoreCallingIdentity(identity)
    }
  }

  private fun isExposed(app: Context): Boolean {
    val settings = app.getDatabasePath("RKStorage")
    return settings.exists() && runCatching { RnKeyValue(settings).get("mindwtr:appSearchIndexingEnabled") == "true" }.getOrDefault(true)
  }

  private fun state(app: Context): Bundle {
    if (!hasAccess(callingPackage, isAllowed(app), MindwtrAppSearchIndex.isSupported())) throw SecurityException("Mindwtr search is not allowed for this app")
    val message = launcherSetupMessage(home(app) == launcher, isExposed(app), WidgetPayloadStore.publishedAppLock(app))
      ?: return Bundle().apply { putString("type", "Ready") }
    val step = if (message == R.string.kvaesitso_home_first) Intent(Settings.ACTION_HOME_SETTINGS)
      else Intent(Intent.ACTION_VIEW, Uri.parse("${app.getString(R.string.mindwtr_link_scheme)}:///settings?settingsScreen=general")).setPackage(app.packageName)
    return Bundle().apply {
      putString("type", "SetupRequired")
      putString("message", app.getString(message))
      putParcelable("setupActivity", PendingIntent.getActivity(app, 0, step, PendingIntent.FLAG_IMMUTABLE))
    }
  }

  override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
    val app = context ?: return null
    return when (method) {
      "getType" -> Bundle().apply { putString("type", "FileSearch") }
      "getConfig" -> Bundle().apply { putString("storageStrategy", "StoreReference") }
      "getState" -> state(app)
      else -> null
    }
  }

  override fun query(uri: Uri, projection: Array<out String>?, queryArgs: Bundle?, cancellationSignal: CancellationSignal?): Cursor? {
    val app = context ?: return null
    val allowed = canSearch(callingPackage, home(app), isAllowed(app), MindwtrAppSearchIndex.isSupported())
    val answer = asMindwtr {
      launcherAnswer(allowed, WidgetPayloadStore.publishedAppLock(app), uri.pathSegments, uri.getQueryParameter("query"), queryArgs?.getString("id"), app.getString(R.string.mindwtr_link_scheme)) { title, id ->
        MindwtrAppSearchIndex.launcherResults(app, title, id)
      }
    } ?: return null
    countAnswer(app, answer.count { it.title.isNotEmpty() })
    val cursor = MatrixCursor(arrayOf("id", "display_name", "uri", "mime_type", "path"))
    for (doc in answer) {
      val kind = app.getString(if (doc.kind == "project") R.string.kvaesitso_project else R.string.kvaesitso_task)
      cursor.newRow().add("id", doc.id).add("display_name", doc.title.ifEmpty { kind }).add("uri", doc.deepLink)
        .add("mime_type", "application/vnd.mindwtr." + doc.kind).add("path", "Mindwtr / $kind")
    }
    return cursor
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
    selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = query(uri, projection, null, null)

  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
