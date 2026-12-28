package com.shubhu.music

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.media.MediaScannerConnection
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaCodec
import java.nio.ByteBuffer
import java.security.MessageDigest
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.webkit.WebView
import androidx.activity.result.ActivityResultLauncher
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Runtime audio permission flow for Shubhu.
 *
 * Android 10-12 (API 29-32): READ_EXTERNAL_STORAGE
 * Android 13+   (API 33+):  READ_MEDIA_AUDIO
 *
 * The Allow/Deny dialog is always Android's own runtime permission dialog.
 * No folder picker (SAF) and no fake permission dialog is used here.
 */
object ShubhuAudioAccess {
  private const val TAG = "ShubhuAudio"
  private const val PREFS = "shubhu_audio_permission"
  private const val KEY_REQUESTED = "requested"
  private const val KEY_EXPLANATION_SHOWN = "explanation_shown"
  private const val KEY_WAS_GRANTED = "was_granted"
  private const val KEY_PERMANENTLY_DENIED = "permanently_denied"
  private const val KEY_LAST_STATE = "last_state"

  const val STATUS_NOT_REQUESTED = "not_requested"
  const val STATUS_REQUESTED = "requesting"
  const val STATUS_GRANTED = "granted"
  const val STATUS_DENIED = "denied"
  const val STATUS_PERMANENTLY_DENIED = "permanently_denied"
  const val STATUS_REVOKED = "revoked"

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private val scanning = AtomicBoolean(false)
  @Volatile private var webViewRef: WeakReference<WebView>? = null
  @Volatile private var launcher: ActivityResultLauncher<String>? = null
  @Volatile private var requesting = false
  @Volatile private var dialogShowing = false

  private data class Snapshot(
    val granted: Boolean,
    val status: String,
    val permission: String,
    val canRequest: Boolean,
    val shouldShowRationale: Boolean,
    val canOpenSettings: Boolean,
    val requested: Boolean,
    val explanationShown: Boolean,
    val wasGranted: Boolean,
  )

  fun audioPermission(): String =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      Manifest.permission.READ_MEDIA_AUDIO
    } else {
      Manifest.permission.READ_EXTERNAL_STORAGE
    }

  private fun prefs(ctx: Context) =
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun registerLauncher(activityResultLauncher: ActivityResultLauncher<String>) {
    launcher = activityResultLauncher
  }

  fun attachWebView(webView: WebView) {
    webViewRef = WeakReference(webView)
  }

  private fun isGranted(ctx: Context): Boolean =
    ContextCompat.checkSelfPermission(ctx.applicationContext, audioPermission()) ==
      PackageManager.PERMISSION_GRANTED

  private fun notifyJs(js: String) {
    val wv = webViewRef?.get() ?: return
    main.post {
      runCatching { wv.evaluateJavascript(js, null) }
    }
  }

  private fun statusMessage(status: String): String = when (status) {
    STATUS_GRANTED -> "Music access granted."
    STATUS_REQUESTED -> "Waiting for Android's permission result."
    STATUS_DENIED -> "Music access was denied. You can retry whenever you are ready."
    STATUS_PERMANENTLY_DENIED ->
      "Music access is turned off in Android settings. Open Settings to allow Shubhu Music to access your music."
    STATUS_REVOKED -> "Music access was revoked. Request access again to scan local music."
    else -> "Music access has not been requested yet."
  }

  /**
   * Builds the current state from Android's real permission check plus the
   * persisted request history. It never reports granted unless Android agrees.
   */
  private fun snapshot(activity: Activity?, ctx: Context): Snapshot {
    val app = ctx.applicationContext
    val p = prefs(app)
    val perm = audioPermission()
    val granted = ContextCompat.checkSelfPermission(app, perm) == PackageManager.PERMISSION_GRANTED
    val requested = p.getBoolean(KEY_REQUESTED, false)
    val wasGranted = p.getBoolean(KEY_WAS_GRANTED, false)
    var permanent = p.getBoolean(KEY_PERMANENTLY_DENIED, false)
    val explanationShown = p.getBoolean(KEY_EXPLANATION_SHOWN, false)
    val rationale = if (!granted && activity != null) {
      runCatching { ActivityCompat.shouldShowRequestPermissionRationale(activity, perm) }
        .getOrDefault(false)
    } else {
      false
    }

    if (granted) {
      if (!wasGranted || !requested || permanent || p.getString(KEY_LAST_STATE, null) != STATUS_GRANTED) {
        p.edit()
          .putBoolean(KEY_REQUESTED, true)
          .putBoolean(KEY_WAS_GRANTED, true)
          .putBoolean(KEY_PERMANENTLY_DENIED, false)
          .putString(KEY_LAST_STATE, STATUS_GRANTED)
          .apply()
      }
      return Snapshot(
        true, STATUS_GRANTED, perm,
        canRequest = false, shouldShowRationale = false, canOpenSettings = false,
        requested = true, explanationShown = explanationShown, wasGranted = true,
      )
    }

    if (requesting) {
      return Snapshot(
        false, STATUS_REQUESTED, perm,
        canRequest = false, shouldShowRationale = rationale, canOpenSettings = false,
        requested = true, explanationShown = explanationShown, wasGranted = wasGranted,
      )
    }

    if (wasGranted) {
      // The permission was granted before and Android now reports it is gone
      // (for example the user revoked it in Android Settings).
      if (p.getString(KEY_LAST_STATE, null) != STATUS_REVOKED) {
        p.edit().putString(KEY_LAST_STATE, STATUS_REVOKED).apply()
      }
      return Snapshot(
        false, STATUS_REVOKED, perm,
        canRequest = true, shouldShowRationale = rationale, canOpenSettings = true,
        requested = requested, explanationShown = explanationShown, wasGranted = true,
      )
    }

    val status: String
    if (permanent) {
      status = STATUS_PERMANENTLY_DENIED
    } else if (!requested) {
      status = STATUS_NOT_REQUESTED
    } else if (rationale) {
      status = STATUS_DENIED
    } else {
      // Requested before, denied, and Android no longer offers the dialog.
      status = STATUS_PERMANENTLY_DENIED
      permanent = true
      p.edit()
        .putBoolean(KEY_PERMANENTLY_DENIED, true)
        .putBoolean(KEY_WAS_GRANTED, false)
        .putString(KEY_LAST_STATE, status)
        .apply()
    }
    if (p.getString(KEY_LAST_STATE, null) != status && !permanent) {
      p.edit().putString(KEY_LAST_STATE, status).apply()
    }
    return Snapshot(
      false, status, perm,
      canRequest = status != STATUS_PERMANENTLY_DENIED,
      shouldShowRationale = rationale,
      canOpenSettings = true,
      requested = requested,
      explanationShown = explanationShown,
      wasGranted = false,
    )
  }

  private fun statusJson(ctx: Context, snap: Snapshot, extraCount: Int? = null): JSONObject {
    val out = JSONObject()
      .put("ok", true)
      .put("granted", snap.granted)
      .put("status", snap.status)
      .put("permission", snap.permission)
      .put("permissionGroup", "audio")
      .put("sdk", Build.VERSION.SDK_INT)
      .put("targetSdk", ctx.applicationContext.applicationInfo.targetSdkVersion)
      .put("canRequest", snap.canRequest)
      .put("shouldShowRationale", snap.shouldShowRationale)
      .put("canOpenSettings", snap.canOpenSettings)
      .put("requested", snap.requested)
      .put("explanationShown", snap.explanationShown)
      .put("wasGranted", snap.wasGranted)
      .put("message", statusMessage(snap.status))
    if (extraCount != null) {
      out.put("localSongCount", extraCount)
    } else if (snap.granted) {
      out.put("localSongCount", ShubhuAudioScanner.lastCount())
    }
    out.put("lastScanAt", ShubhuAudioScanner.lastScanAt())
    return out
  }

  private fun publishStatus(ctx: Context, snap: Snapshot, extraCount: Int? = null) {
    val json = statusJson(ctx, snap, extraCount)
    notifyJs("window.__shubhuAudioPermission && window.__shubhuAudioPermission($json)")
  }

  private fun publishCurrent(activity: Activity, extraCount: Int? = null) {
    val ctx = activity.applicationContext
    publishStatus(ctx, snapshot(activity, ctx), extraCount)
  }

  // ── Lifecycle hooks ─────────────────────────────────────────────────────

  /** Called once shortly after the activity starts. */
  fun onLaunch(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    Log.i(
      TAG,
      "onLaunch status=${snap.status} granted=${snap.granted} permission=${snap.permission} sdk=${Build.VERSION.SDK_INT}",
    )
    if (snap.granted) {
      publishStatus(ctx, snap)
      scanAndNotify(ctx)
    } else if (snap.status == STATUS_NOT_REQUESTED && !snap.explanationShown) {
      // First launch: ask with Android's own runtime permission dialog. The
      // answer is stored, so later launches never pop the dialog again.
      prefs(ctx).edit().putBoolean(KEY_EXPLANATION_SHOWN, true).apply()
      launchSystemPermissionFromMain(activity)
    } else {
      publishStatus(ctx, snap)
    }
  }

  /** Rechecks the real Android permission state every time the app resumes. */
  fun onResume(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    Log.i(TAG, "onResume status=${snap.status} granted=${snap.granted}")
    if (snap.granted) {
      publishStatus(ctx, snap)
      scanAndNotify(ctx)
    } else {
      ShubhuAudioScanner.clearCache()
      publishStatus(ctx, snap)
    }
  }

  /** Called when the web layer calls ShubhuNative.initialize(). */
  fun onJsReady(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    publishStatus(ctx, snap)
    if (snap.granted) {
      val cached = ShubhuAudioScanner.lastResult()
      if (cached != null) {
        notifyJs("window.__shubhuLocalSongs && window.__shubhuLocalSongs($cached)")
      } else {
        scanAndNotify(ctx)
      }
    }
  }

  // ── Explanation dialog (not a permission dialog) ───────────────────────

  private fun showExplanationDialog(activity: Activity) {
    main.post {
      if (dialogShowing || activity.isFinishing || activity.isDestroyed) return@post
      dialogShowing = true
      val ctx = activity.applicationContext
      try {
        AlertDialog.Builder(activity)
          .setTitle("Music access")
          .setMessage("Allow Shubhu Music to access your music so you can play songs already stored on your phone.")
          .setPositiveButton("Continue") { _, _ ->
            dialogShowing = false
            prefs(ctx).edit().putBoolean(KEY_EXPLANATION_SHOWN, true).apply()
            launchSystemPermissionFromMain(activity)
          }
          .setNegativeButton("Not now") { _, _ ->
            dialogShowing = false
            prefs(ctx).edit().putBoolean(KEY_EXPLANATION_SHOWN, true).apply()
            publishCurrent(activity)
          }
          .setOnCancelListener {
            dialogShowing = false
            prefs(ctx).edit().putBoolean(KEY_EXPLANATION_SHOWN, true).apply()
            publishCurrent(activity)
          }
          .setOnDismissListener { dialogShowing = false }
          .show()
      } catch (t: Throwable) {
        dialogShowing = false
        Log.w(TAG, "could not show music access explanation: ${t.message}")
        publishCurrent(activity)
      }
    }
  }

  private fun showSettingsDialog(activity: Activity) {
    main.post {
      if (dialogShowing || activity.isFinishing || activity.isDestroyed) return@post
      dialogShowing = true
      try {
        AlertDialog.Builder(activity)
          .setTitle("Music access is off")
          .setMessage("Music access is turned off in Android settings. Open Settings to allow Shubhu Music to access your music.")
          .setPositiveButton("Open settings") { _, _ ->
            dialogShowing = false
            openAppSettings(activity)
          }
          .setNegativeButton("Cancel") { _, _ -> dialogShowing = false }
          .setOnCancelListener { dialogShowing = false }
          .setOnDismissListener { dialogShowing = false }
          .show()
      } catch (t: Throwable) {
        dialogShowing = false
        Log.w(TAG, "could not show settings dialog: ${t.message}")
      }
    }
  }

  // ── Genuine Android runtime permission dialog ──────────────────────────

  /** Must be called on the main thread. */
  private fun launchSystemPermissionFromMain(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    val ctx = activity.applicationContext
    if (isGranted(ctx)) {
      publishCurrent(activity)
      return
    }
    val snap = snapshot(activity, ctx)
    if (snap.status == STATUS_PERMANENTLY_DENIED) {
      showSettingsDialog(activity)
      return
    }
    if (requesting) return
    val resultLauncher = launcher
    if (resultLauncher == null) {
      Log.w(TAG, "audio permission launcher is not registered")
      publishCurrent(activity)
      return
    }
    requesting = true
    prefs(ctx).edit().putBoolean(KEY_REQUESTED, true).apply()
    publishCurrent(activity)
    val perm = audioPermission()
    try {
      Log.i(TAG, "requesting Android runtime permission=$perm sdk=${Build.VERSION.SDK_INT}")
      resultLauncher.launch(perm)
    } catch (t: Throwable) {
      requesting = false
      Log.w(TAG, "permission request failed: ${t.message}")
      publishCurrent(activity)
    }
  }

  /** ActivityResult callback for ActivityResultContracts.RequestPermission. */
  fun onPermissionResult(activity: Activity, granted: Boolean) {
    requesting = false
    val ctx = activity.applicationContext
    val perm = audioPermission()
    val actuallyGranted = isGranted(ctx)
    val p = prefs(ctx)
    Log.i(
      TAG,
      "permission result granted=$granted actual=$actuallyGranted perm=$perm sdk=${Build.VERSION.SDK_INT}",
    )
    if (granted && actuallyGranted) {
      p.edit()
        .putBoolean(KEY_REQUESTED, true)
        .putBoolean(KEY_WAS_GRANTED, true)
        .putBoolean(KEY_PERMANENTLY_DENIED, false)
        .putString(KEY_LAST_STATE, STATUS_GRANTED)
        .apply()
      ShubhuAudioScanner.clearCache()
      publishCurrent(activity)
      scanAndNotify(ctx, force = true)
    } else {
      val rationale = runCatching {
        ActivityCompat.shouldShowRequestPermissionRationale(activity, perm)
      }.getOrDefault(false)
      val permanent = !rationale
      p.edit()
        .putBoolean(KEY_REQUESTED, true)
        .putBoolean(KEY_WAS_GRANTED, false)
        .putBoolean(KEY_PERMANENTLY_DENIED, permanent)
        .putString(KEY_LAST_STATE, if (permanent) STATUS_PERMANENTLY_DENIED else STATUS_DENIED)
        .apply()
      Log.i(TAG, "permission denied rationale=$rationale permanent=$permanent")
      publishCurrent(activity)
      // On permanent denial Android will no longer show its runtime dialog.
      // Offer the app's system settings page once, right after that denial, so
      // the user has a clear path to enable access. Later launches stay quiet.
      if (permanent) showSettingsDialog(activity)
    }
  }

  // ── Scanning ────────────────────────────────────────────────────────────

  private fun scanAndNotify(ctx: Context, force: Boolean = false) {
    val app = ctx.applicationContext
    if (!force) {
      val cached = ShubhuAudioScanner.lastResult()
      if (cached != null) {
        notifyJs("window.__shubhuLocalSongs && window.__shubhuLocalSongs($cached)")
        return
      }
    }
    if (!scanning.compareAndSet(false, true)) return
    worker.execute {
      try {
        if (!isGranted(app)) {
          ShubhuAudioScanner.clearCache()
          return@execute
        }
        val result = ShubhuAudioScanner.scan(app)
        if (result.optBoolean("ok")) {
          notifyJs("window.__shubhuLocalSongs && window.__shubhuLocalSongs($result)")
          publishStatus(app, snapshot(null, app), result.optInt("count", 0))
        } else {
          Log.w(TAG, "auto scan failed: ${result.optString("errorCode")} ${result.optString("error")}")
          notifyJs("window.__shubhuLocalSongs && window.__shubhuLocalSongs($result)")
        }
      } catch (t: Throwable) {
        Log.w(TAG, "auto scan threw: ${t.message}")
      } finally {
        scanning.set(false)
      }
    }
  }

  // ── Bridge entry points ─────────────────────────────────────────────────

  fun checkFromBridge(activity: Activity): String {
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    if (!snap.granted) ShubhuAudioScanner.clearCache()
    return statusJson(ctx, snap).toString()
  }

  fun requestFromBridge(activity: Activity): String {
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    if (snap.granted) return statusJson(ctx, snap).toString()
    if (snap.status == STATUS_PERMANENTLY_DENIED) {
      showSettingsDialog(activity)
      return statusJson(ctx, snap).toString()
    }
    if (requesting) return statusJson(ctx, snapshot(activity, ctx)).toString()

    requesting = true
    prefs(ctx).edit().putBoolean(KEY_REQUESTED, true).apply()
    val reqSnap = snapshot(activity, ctx)
    publishStatus(ctx, reqSnap)
    val perm = audioPermission()
    main.post {
      if (activity.isFinishing || activity.isDestroyed) {
        requesting = false
        return@post
      }
      if (isGranted(ctx)) {
        requesting = false
        publishCurrent(activity)
        scanAndNotify(ctx, force = true)
        return@post
      }
      val resultLauncher = launcher
      if (resultLauncher == null) {
        requesting = false
        Log.w(TAG, "audio permission launcher is not registered")
        publishCurrent(activity)
        return@post
      }
      try {
        Log.i(TAG, "requesting Android runtime permission=$perm sdk=${Build.VERSION.SDK_INT}")
        resultLauncher.launch(perm)
      } catch (t: Throwable) {
        requesting = false
        Log.w(TAG, "permission request failed: ${t.message}")
        publishCurrent(activity)
      }
    }
    return statusJson(ctx, reqSnap).toString()
  }

  fun openSettingsFromBridge(activity: Activity): String {
    return try {
      main.post { openAppSettings(activity) }
      JSONObject().put("ok", true).toString()
    } catch (t: Throwable) {
      JSONObject().put("ok", false).put("error", t.message ?: "Could not open app settings").toString()
    }
  }

  private fun openAppSettings(activity: Activity) {
    try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${activity.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(intent)
    } catch (t: Throwable) {
      Log.w(TAG, "could not open app settings: ${t.message}")
    }
  }

  fun scanFromBridge(activity: Activity): String {
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    if (!snap.granted) {
      ShubhuAudioScanner.clearCache()
      return JSONObject()
        .put("ok", false)
        .put("granted", false)
        .put("status", snap.status)
        .put("permission", snap.permission)
        .put("errorCode", "permission_denied")
        .put("error", statusMessage(snap.status))
        .put("songs", JSONArray())
        .put("count", 0)
        .put("scannedAt", System.currentTimeMillis())
        .put("scanDurationMs", 0L)
        .put("sdk", Build.VERSION.SDK_INT)
        .put("source", "mediastore")
        .toString()
    }
    val result = ShubhuAudioScanner.scan(ctx)
    if (!result.optBoolean("ok")) {
      // Refresh the permission snapshot in case access was revoked mid-scan.
      snapshot(activity, ctx)
    }
    return result.toString()
  }

  fun storageStatusFromBridge(activity: Activity): String {
    val ctx = activity.applicationContext
    val snap = snapshot(activity, ctx)
    val out = JSONObject()
      .put("ok", true)
      .put("sdk", Build.VERSION.SDK_INT)
      .put("targetSdk", ctx.applicationInfo.targetSdkVersion)
      .put("granted", snap.granted)
      .put("status", snap.status)
      .put("permission", statusJson(ctx, snap))
      .put("scanner", JSONObject()
        .put("available", snap.granted)
        .put("lastScanAt", ShubhuAudioScanner.lastScanAt())
        .put("lastCount", if (snap.granted) ShubhuAudioScanner.lastCount() else 0))
      .put("rootFolder", ShubhuPublicDownloads.ROOT)
      .put("androidFolder", "Internal Storage/${ShubhuPublicDownloads.ROOT}")
      .put("downloadsFolder", ShubhuPublicDownloads.downloadsFolderLabel())
    val publicStorage = try {
      JSONObject(ShubhuPublicStorage.status(ctx))
    } catch (t: Throwable) {
      JSONObject()
        .put("ok", false)
        .put("status", "error")
        .put("error", t.message ?: "Public storage status failed")
    }
    out.put("publicStorage", publicStorage)
    return out.toString()
  }
}

/**
 * Native MediaStore audio scanner. Reads shared music already on the phone and
 * returns content:// URIs that ExoPlayer can play directly, without copying
 * files into app-private storage or IndexedDB.
 */
object ShubhuAudioScanner {
  private const val TAG = "ShubhuAudio"

  @Volatile private var cached: JSONObject? = null
  @Volatile private var cachedAt: Long = 0L
  @Volatile private var cachedCount: Int = 0

  fun hasResult(): Boolean = cached != null
  fun lastResult(): JSONObject? = cached
  fun lastScanAt(): Long = cachedAt
  fun lastCount(): Int = cachedCount

  fun clearCache() {
    cached = null
    cachedAt = 0L
    cachedCount = 0
  }

  @Synchronized
  fun scan(ctx: Context): JSONObject {
    val started = System.currentTimeMillis()
    val app = ctx.applicationContext
    val perm = ShubhuAudioAccess.audioPermission()
    if (ContextCompat.checkSelfPermission(app, perm) != PackageManager.PERMISSION_GRANTED) {
      clearCache()
      return failure(started, "permission_denied", "Audio permission is not granted.", granted = false)
    }

    val resolver = app.contentResolver
    val collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
    val projection = ArrayList<String>()
    projection.add(MediaStore.Audio.Media._ID)
    projection.add(MediaStore.Audio.Media.TITLE)
    projection.add(MediaStore.Audio.Media.ARTIST)
    projection.add(MediaStore.Audio.Media.ALBUM)
    projection.add(MediaStore.Audio.Media.ALBUM_ID)
    projection.add(MediaStore.Audio.Media.DURATION)
    projection.add(MediaStore.Audio.Media.SIZE)
    projection.add(MediaStore.Audio.Media.MIME_TYPE)
    projection.add(MediaStore.Audio.Media.DISPLAY_NAME)
    projection.add(MediaStore.Audio.Media.DATE_MODIFIED)
    projection.add(MediaStore.Audio.Media.IS_MUSIC)
    projection.add(MediaStore.Audio.Media.IS_RINGTONE)
    projection.add(MediaStore.Audio.Media.IS_NOTIFICATION)
    projection.add(MediaStore.Audio.Media.IS_ALARM)
    val hasRelativePath = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
    if (hasRelativePath) {
      projection.add(MediaStore.Audio.Media.RELATIVE_PATH)
    } else {
      projection.add(MediaStore.Audio.Media.DATA)
    }

    // IS_MUSIC excludes system notification sounds, alarms and ringtones.
    val selection = "${MediaStore.Audio.Media.IS_MUSIC} != 0 AND ${MediaStore.Audio.Media.DURATION} >= 1000"
    val sortOrder = "${MediaStore.Audio.Media.TITLE} COLLATE NOCASE ASC"
    val songs = JSONArray()
    var cursor: Cursor? = null
    try {
      cursor = resolver.query(
        collection,
        projection.toTypedArray(),
        selection,
        null,
        sortOrder,
      )
        ?: return failure(started, "storage_unavailable", "Android MediaStore is not available.", granted = true)

      val idxId = cursor.getColumnIndex(MediaStore.Audio.Media._ID)
      val idxTitle = cursor.getColumnIndex(MediaStore.Audio.Media.TITLE)
      val idxArtist = cursor.getColumnIndex(MediaStore.Audio.Media.ARTIST)
      val idxAlbum = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM)
      val idxAlbumId = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM_ID)
      val idxDuration = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION)
      val idxSize = cursor.getColumnIndex(MediaStore.Audio.Media.SIZE)
      val idxMime = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE)
      val idxDisplayName = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME)
      val idxDateModified = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_MODIFIED)
      val idxRingtone = cursor.getColumnIndex(MediaStore.Audio.Media.IS_RINGTONE)
      val idxNotification = cursor.getColumnIndex(MediaStore.Audio.Media.IS_NOTIFICATION)
      val idxAlarm = cursor.getColumnIndex(MediaStore.Audio.Media.IS_ALARM)
      val idxRelative = cursor.getColumnIndex(
        if (hasRelativePath) MediaStore.Audio.Media.RELATIVE_PATH else MediaStore.Audio.Media.DATA,
      )
      if (idxId < 0) {
        return failure(started, "scan_failed", "MediaStore did not return an audio id column.", granted = true)
      }

      while (cursor.moveToNext()) {
        val id = cursor.getLong(idxId)
        if (id <= 0L) continue
        val displayName = stringAt(cursor, idxDisplayName).ifBlank { "Unknown Track" }
        val rawTitle = stringAt(cursor, idxTitle)
        val title = rawTitle.ifBlank {
          displayName.substringBeforeLast('.').ifBlank { "Unknown Title" }
        }
        val artist = cleanUnknown(stringAt(cursor, idxArtist), "Unknown Artist")
        val album = cleanUnknown(stringAt(cursor, idxAlbum), "Unknown Album")
        val albumId = longAt(cursor, idxAlbumId, 0L)
        val durationMs = longAt(cursor, idxDuration, 0L)
        val fileSize = longAt(cursor, idxSize, 0L)
        val mimeType = stringAt(cursor, idxMime).ifBlank { "audio/*" }
        val dateModified = longAt(cursor, idxDateModified, 0L)
        val rawLocation = stringAt(cursor, idxRelative)
        val relativePath = if (hasRelativePath) rawLocation else legacyRelativePath(rawLocation)
        // Exclude system sounds even if Android marked them as music. IS_MUSIC
        // already hides most of them; these flags and folders are a second,
        // reliable guard for ringtones, alarms and notification sounds.
        val isSystemSound =
          longAt(cursor, idxRingtone, 0L) == 1L ||
            longAt(cursor, idxNotification, 0L) == 1L ||
            longAt(cursor, idxAlarm, 0L) == 1L
        val normalizedPath = relativePath.replace('\\', '/').trimStart('/').lowercase()
        val isSystemFolder = listOf(
          "ringtones/", "notifications/", "alarms/",
          "media/audio/ringtones/", "media/audio/notifications/", "media/audio/alarms/",
        ).any { normalizedPath.startsWith(it) }
        if (isSystemSound || isSystemFolder) continue
        val contentUri = ContentUris.withAppendedId(collection, id).toString()
        val albumArtwork: Any = if (albumId > 0L) {
          ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId).toString()
        } else {
          JSONObject.NULL
        }

        val song = JSONObject()
          .put("id", id)
          .put("mediaId", id)
          .put("title", title)
          .put("artist", artist)
          .put("album", album)
          .put("albumId", albumId)
          .put("durationMs", durationMs)
          .put("fileSize", fileSize)
          .put("size", fileSize)
          .put("mimeType", mimeType)
          .put("displayName", displayName)
          .put("relativePath", relativePath)
          .put("contentUri", contentUri)
          .put("dateModified", dateModified)
          .put("dateModifiedMs", dateModified * 1000L)
          .put("albumArtwork", albumArtwork)
          .put("isMusic", true)
          .put("source", "mediastore")
        songs.put(song)
      }
    } catch (e: SecurityException) {
      clearCache()
      Log.w(TAG, "scan SecurityException: ${e.message}")
      return failure(started, "permission_revoked", "Android no longer permits access to local music.", granted = false)
    } catch (t: Throwable) {
      Log.w(TAG, "scan failed: ${t.javaClass.simpleName}: ${t.message}")
      return failure(started, "scan_failed", "Could not scan local music: ${t.message ?: t.javaClass.simpleName}", granted = true)
    } finally {
      runCatching { cursor?.close() }
    }

    val finished = System.currentTimeMillis()
    val count = songs.length()
    val result = JSONObject()
      .put("ok", true)
      .put("granted", true)
      .put("count", count)
      .put("songs", songs)
      .put("scannedAt", finished)
      .put("scanDurationMs", finished - started)
      .put("permission", perm)
      .put("sdk", Build.VERSION.SDK_INT)
      .put("source", "mediastore")
    cached = result
    cachedAt = finished
    cachedCount = count
    Log.i(TAG, "scan ok count=$count ms=${finished - started} permission=$perm sdk=${Build.VERSION.SDK_INT}")
    return result
  }

  private fun failure(started: Long, code: String, message: String, granted: Boolean): JSONObject {
    val now = System.currentTimeMillis()
    return JSONObject()
      .put("ok", false)
      .put("granted", granted)
      .put("errorCode", code)
      .put("error", message)
      .put("songs", JSONArray())
      .put("count", 0)
      .put("scannedAt", now)
      .put("scanDurationMs", now - started)
      .put("permission", ShubhuAudioAccess.audioPermission())
      .put("sdk", Build.VERSION.SDK_INT)
      .put("source", "mediastore")
  }

  private fun stringAt(cursor: Cursor, index: Int): String {
    if (index < 0 || cursor.isNull(index)) return ""
    return cursor.getString(index)?.trim().orEmpty()
  }

  private fun longAt(cursor: Cursor, index: Int, fallback: Long): Long {
    if (index < 0 || cursor.isNull(index)) return fallback
    return runCatching { cursor.getLong(index) }.getOrDefault(fallback)
  }

  private fun cleanUnknown(value: String, fallback: String): String {
    val cleaned = value.trim()
    if (cleaned.isEmpty() || cleaned.equals("<unknown>", ignoreCase = true)) return fallback
    return cleaned
  }

  private fun legacyRelativePath(data: String): String {
    if (data.isBlank()) return ""
    val marker = "/emulated/0/"
    val index = data.indexOf(marker)
    val relative = if (index >= 0) data.substring(index + marker.length) else data.trimStart('/')
    val slash = relative.lastIndexOf('/')
    return if (slash > 0) relative.substring(0, slash + 1) else ""
  }
}

/**
 * Writes downloaded audio into public shared storage using MediaStore and
 * RELATIVE_PATH. On Android 10+ the app can create its own files under
 * Music/Shubhu/... without broad storage permissions, and the files are
 * visible in File Manager and survive uninstall.
 */
object ShubhuPublicDownloads {
  private const val TAG = "ShubhuDownloads"
  const val ROOT = "Music/Shubhu"
  private const val PENDING_COPIES = "shubhu_pending_public_copies"

  /** Shown in Settings; built from the same folder the publisher writes to. */
  fun downloadsFolderLabel(): String = "Internal Storage/$ROOT/Downloads"

  @Synchronized
  fun publishDownload(
    ctx: Context, title: String, source: File, mimeType: String?, destination: String? = null,
  ): JSONObject {
    val collection = destination?.let { runCatching { JSONObject(it) }.getOrNull() }
    val id = collection?.optString("id").orEmpty()
    val kind = collection?.optString("kind").orEmpty()
    val name = collection?.optString("title").orEmpty()
    var folder = "Downloads"
    if (id.isNotBlank() && name.isNotBlank() && kind in setOf("playlist", "album", "mix", "liked", "podcast")) {
      val prefs = ctx.getSharedPreferences("shubhu_download_folders", Context.MODE_PRIVATE)
      val key = "$kind:$id"
      val previous = prefs.getString(key, null)
      if (previous != null) {
        folder = previous
      } else {
        val base = ShubhuPublicStorage.sanitizeFolderName(name, "Collection").trimStart('.').ifBlank { "Collection" }.take(70)
        val used = prefs.all.values.filterIsInstance<String>().toSet() + "Downloads"
        folder = ShubhuPublicStorage.uniqueFolderName(base, used)
        if (!prefs.edit().putString(key, folder).commit()) {
          return errorJson("folder_unavailable", "Could not save the collection's download folder.")
        }
      }
    }
    return publishAudio(ctx, title, source, mimeType, "Downloads/$folder")
  }

  /** Retire a prior song-folder copy only when both files match app receipts. */
  @Synchronized
  fun retireSongFolderCopy(ctx: Context, oldUri: String, newUri: String, title: String): Boolean {
    if (oldUri.isBlank() || newUri.isBlank() || oldUri == newUri) return false
    val prefs = ctx.getSharedPreferences("shubhu_public_copies", Context.MODE_PRIVATE)
    val receipts = prefs.all.values.mapNotNull {
      (it as? String)?.let { raw -> runCatching { JSONObject(raw) }.getOrNull() }
    }
    val root = "$ROOT/Downloads/"
    val legacyFolder = root + ShubhuPublicStorage.sanitizeFolderName(title.trim(), "Song") + "/"
    fun valid(value: String, folder: (String) -> Boolean): Pair<Uri, JSONObject>? {
      val uri = Uri.parse(value)
      val receipt = receipts.firstOrNull {
        it.optString("uri") == value && folder(it.optString("relativePath"))
      } ?: return null
      if (!hasPublicCopy(ctx, value, receipt.optLong("bytes"))) return null
      val hash = runCatching { ctx.contentResolver.openInputStream(uri)?.let { digest(it) } }.getOrNull()
      if (hash.isNullOrEmpty() || hash != receipt.optString("sha256")) return null
      return uri to receipt
    }
    val (old, receipt) = valid(oldUri) { it == legacyFolder } ?: return false
    val (_, replacement) = valid(newUri) {
      it.startsWith(root) && it.removePrefix(root).trimEnd('/').let { name -> name.isNotEmpty() && '/' !in name }
    } ?: return false
    val sourceDigests = prefs.all.entries.mapNotNull { (key, value) ->
      if (value == receipt.toString()) key.substringAfterLast(':') else null
    }.toSet()
    val sameSource = prefs.all.entries.any { (key, value) ->
      value == replacement.toString() && key.substringAfterLast(':') in sourceDigests
    }
    if (!sameSource) return false
    return runCatching {
      when (old.scheme) {
        "content" -> old.authority == "media" && ctx.contentResolver.delete(old, null, null) == 1
        "file" -> {
          val file = old.path?.let(::File)?.canonicalFile ?: return@runCatching false
          val music = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
          val expected = File(music, legacyFolder.removePrefix("Music/")).canonicalFile
          file.parentFile == expected && file.delete()
        }
        else -> false
      }
    }.getOrDefault(false)
  }

  /** Inspect the actual container and codec; the provider's MIME may be wrong. */
  private fun audioMime(file: File): String {
    val header = ByteArray(12)
    file.inputStream().use { if (it.read(header) < 12) throw IOException("Audio file is truncated") }
    val extractor = MediaExtractor()
    val codec = try {
      extractor.setDataSource(file.absolutePath)
      val codecs = (0 until extractor.trackCount).map { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME).orEmpty() }
      if (codecs.any { it.startsWith("video/") }) throw IOException("Audio-only download expected")
      codecs.firstOrNull { it.startsWith("audio/") } ?: throw IOException("No audio track found")
    } finally { extractor.release() }
    fun ascii(offset: Int, count: Int) = String(header, offset, count, Charsets.US_ASCII)
    return when {
      header.take(4).map { it.toInt() and 255 } == listOf(0x1a, 0x45, 0xdf, 0xa3) -> {
        if (codec != "audio/opus" && codec != "audio/vorbis") throw IOException("Unsupported WebM codec: $codec")
        "audio/webm"
      }
      ascii(4, 4) == "ftyp" -> "audio/mp4"
      ascii(0, 4) == "OggS" -> "audio/ogg"
      ascii(0, 4) == "fLaC" -> "audio/flac"
      ascii(0, 4) == "RIFF" && ascii(8, 4) == "WAVE" -> "audio/wav"
      codec == "audio/mpeg" -> "audio/mpeg"
      codec == "audio/mp4a-latm" && (header[0].toInt() and 255) == 255 -> "audio/aac"
      else -> throw IOException("Unsupported audio container ($codec)")
    }
  }

  /** Q+ platform Ogg muxer copies compressed Opus packets, no decode/re-encode. */
  private fun remuxOpus(source: File, dest: File) {
    val extractor = MediaExtractor()
    var muxer: MediaMuxer? = null
    try {
      extractor.setDataSource(source.absolutePath)
      val index = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME) == "audio/opus"
      } ?: throw IOException("WebM does not contain Opus; cannot losslessly remux")
      extractor.selectTrack(index)
      val writer = MediaMuxer(dest.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_OGG)
      muxer = writer
      val track = writer.addTrack(extractor.getTrackFormat(index))
      writer.start()
      val buffer = ByteBuffer.allocateDirect(1024 * 1024)
      val info = MediaCodec.BufferInfo()
      var samples = 0
      while (true) {
        buffer.clear()
        val size = extractor.readSampleData(buffer, 0)
        if (size < 0) break
        if (size > buffer.capacity()) throw IOException("Opus packet exceeds buffer")
        info.set(0, size, extractor.sampleTime.coerceAtLeast(0L), 0)
        writer.writeSampleData(track, buffer, info)
        samples++
        extractor.advance()
      }
      if (samples == 0) throw IOException("No Opus packets found")
      writer.stop()
    } finally {
      runCatching { muxer?.release() }
      extractor.release()
    }
    if (audioMime(dest) != "audio/ogg") throw IOException("Ogg remux validation failed")
  }

  private fun digest(input: java.io.InputStream): String = input.use {
    val md = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val n = it.read(buffer)
      if (n < 0) break
      md.update(buffer, 0, n)
    }
    md.digest().joinToString("") { b -> "%02x".format(b.toInt() and 255) }
  }

  @Synchronized
  fun publishAudio(ctx: Context, title: String, source: File, rawMimeType: String?, relativeFolder: String): JSONObject {
    if (!source.exists() || source.length() < 1L) return errorJson("missing_source", "The downloaded audio file is not available.")
    var temporary: File? = null
    return try {
      val mime = audioMime(source)
      if (rawMimeType?.substringBefore(';')?.trim()?.lowercase() != mime) Log.i(TAG, "using detected audio format $mime")
      val folder = buildRelativePath(relativeFolder)
      // Track source bytes across container conversion, and reuse the prior verified
      // publication even if a new Ogg mux produces different container headers.
      val key = "v2:$folder:${digest(source.inputStream())}"
      val prefs = ctx.getSharedPreferences("shubhu_public_copies", Context.MODE_PRIVATE)
      val previous = prefs.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
      if (previous != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val uri = Uri.parse(previous.optString("uri"))
        val stored = verifyStored(ctx.contentResolver, uri)
        if (stored != null && stored.optLong("size") == previous.optLong("bytes") &&
            stored.optString("relativePath") == folder && stored.optString("displayName") == previous.optString("displayName") &&
            sameFormat(previous.optString("mimeType"), stored.optString("mimeType")) &&
            runCatching { ctx.contentResolver.openInputStream(uri)?.let { digest(it) } == previous.optString("sha256") }.getOrDefault(false)) {
          return previous.put("existing", true).put("sourceBytes", source.length())
        }
      }
      var payload = source
      var outputMime = mime
      if (mime == "audio/webm" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val temp = File.createTempFile("shubhu-opus-", ".ogg", ctx.cacheDir)
        temporary = temp
        remuxOpus(source, temp)
        payload = temp
        outputMime = "audio/ogg"
      }
      val result = publishPrepared(ctx, title, payload, outputMime, relativeFolder)
      if (result.optBoolean("ok")) {
        result.put("sourceBytes", source.length()).put("sha256", digest(payload.inputStream()))
        prefs.edit().putString(key, result.toString()).commit()
      }
      result
    } catch (t: Throwable) {
      Log.w(TAG, "audio preparation failed: ${t.message}")
      errorJson("format_failed", t.message ?: "Could not prepare compatible audio")
    } finally { temporary?.delete() }
  }

  private fun publishPrepared(
    ctx: Context,
    title: String,
    source: File,
    rawMimeType: String?,
    relativeFolder: String,
  ): JSONObject {
    if (!source.exists() || source.length() < 1L) {
      return errorJson("missing_source", "The downloaded audio file is not available.")
    }
    val app = ctx.applicationContext
    val cleanTitle = title.trim().ifEmpty { source.nameWithoutExtension.ifBlank { "Song" } }
    val safeName = ShubhuPublicStorage.sanitizeFolderName(cleanTitle, "Song")
    val mime = rawMimeType ?: return errorJson("format_failed", "Missing audio format")
    val ext = ShubhuPublicStorage.extensionForAudioMimeType(mime).ifEmpty { return errorJson("format_failed", "Unsupported audio format") }
    val folder = buildRelativePath(relativeFolder)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return publishLegacy(ctx, cleanTitle, safeName, mime, ext, folder, source)
    }
    val resolver = app.contentResolver
    val collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val bytes = source.length()
    val pending = app.getSharedPreferences(PENDING_COPIES, Context.MODE_PRIVATE)
    // Only receipts from this publisher are eligible for cleanup, and only
    // while MediaStore still marks them pending. Finalized files are kept.
    for (key in pending.all.keys) {
      val stale = Uri.parse(key)
      val handled = runCatching {
        resolver.query(stale, arrayOf(MediaStore.Audio.Media.IS_PENDING), null, null, null)?.use {
          if (it.moveToFirst() && it.getInt(0) == 1) resolver.delete(stale, null, null) == 1 else true
        } ?: false
      }.getOrDefault(false)
      if (handled) pending.edit().remove(key).apply()
    }

    try {
      // Reuse an identical public copy if one already exists, otherwise pick a
      // free name so existing downloads are never overwritten or deleted.
      var displayName = "$safeName.$ext"
      var suffix = 2
      while (true) {
        val existing = findExisting(resolver, collection, folder, displayName)
        if (existing == null) break
        val existingUri = ContentUris.withAppendedId(collection, existing.optLong("id"))
        val sameBytes = existing.optLong("size", -1L) == bytes && runCatching {
          resolver.openInputStream(existingUri)?.let { digest(it) } == digest(source.inputStream())
        }.getOrDefault(false)
        val stored = if (sameBytes) verifyStored(resolver, existingUri) else null
        if (stored != null && stored.optString("relativePath") == folder &&
            stored.optString("displayName") == displayName && sameFormat(mime, stored.optString("mimeType")) &&
            stored.optLong("size", -1L) == bytes) {
          val publicPath = "Internal storage/$folder$displayName"
          Log.i(TAG, "public audio already exists path=$publicPath bytes=$bytes")
          return JSONObject()
            .put("ok", true)
            .put("existing", true)
            .put("verified", true)
            .put("uri", existingUri.toString())
            .put("relativePath", folder)
            .put("displayName", displayName)
            .put("publicPath", publicPath)
            .put("bytes", bytes)
            .put("mimeType", mime)
        }
        displayName = "$safeName ($suffix).$ext"
        suffix += 1
        if (suffix > 999) {
          return errorJson("name_conflict", "Could not find a free file name in public Downloads.")
        }
      }

      val values = ContentValues().apply {
        put(MediaStore.Audio.Media.DISPLAY_NAME, displayName)
        put(MediaStore.Audio.Media.TITLE, cleanTitle)
        put(MediaStore.Audio.Media.MIME_TYPE, mime)
        put(MediaStore.Audio.Media.RELATIVE_PATH, folder)
        put(MediaStore.Audio.Media.IS_MUSIC, 1)
        put(MediaStore.Audio.Media.IS_PENDING, 1)
      }
      val uri = resolver.insert(collection, values)
        ?: throw IOException("Android MediaStore did not create a file entry.")
      try {
        if (!pending.edit().putBoolean(uri.toString(), true).commit()) {
          throw IOException("Could not record the pending public copy.")
        }
        val out = resolver.openOutputStream(uri, "w")
          ?: throw IOException("Could not open the public download file for writing.")
        val written = out.use { stream ->
          source.inputStream().use { input -> input.copyTo(stream) }
        }
        if (written != bytes) throw IOException("Public copy stopped at $written of $bytes bytes.")
        val done = ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }
        if (resolver.update(uri, done, null, null) != 1) throw IOException("MediaStore did not finalize the public file.")
        pending.edit().remove(uri.toString()).apply()
      } catch (t: Throwable) {
        if (runCatching { resolver.delete(uri, null, null) }.getOrDefault(0) == 1) {
          pending.edit().remove(uri.toString()).apply()
        }
        throw t
      }
      // Verify the stored entry: the real MediaStore row, its size and its
      // actual location. Never report success from the request values alone.
      var stored = verifyStored(resolver, uri)
      repeat(2) {
        if (stored == null) {
          Thread.sleep(80)
          stored = verifyStored(resolver, uri)
        }
      }
      val verified = stored
      if (verified == null || verified.optLong("size", -1L) != bytes ||
          verified.optString("relativePath") != folder || !sameFormat(mime, verified.optString("mimeType")) ||
          !verified.optString("displayName").endsWith(".$ext", ignoreCase = true)) {
        // A delayed or mismatched metadata row does not justify deleting a
        // complete, finalized file. Recovery can recheck it and reuse it.
        if (verified != null && verified.optLong("size", -1L) != bytes) {
          runCatching { resolver.delete(uri, null, null) }
        }
        Log.w(TAG, "public audio verify failed uri=$uri expected=$bytes got=${verified?.optLong("size", -1L)}")
        return errorJson("verify_failed", "The public copy could not be verified in Music/Shubhu/Downloads.")
      }
      val actualName = verified.optString("displayName", displayName).ifBlank { displayName }
      val actualFolder = verified.optString("relativePath", folder).let { if (it.endsWith("/")) it else "$it/" }
      val publicPath = "Internal Storage/$actualFolder$actualName"
      Log.i(TAG, "saved public audio path=$publicPath bytes=$bytes uri=$uri")
      return JSONObject()
        .put("ok", true)
        .put("existing", false)
        .put("verified", true)
        .put("uri", uri.toString())
        .put("relativePath", actualFolder)
        .put("displayName", actualName)
        .put("publicPath", publicPath)
        .put("bytes", bytes)
        .put("mimeType", mime)
    } catch (t: Throwable) {
      Log.w(TAG, "public audio save failed: ${t.javaClass.simpleName}: ${t.message}")
      return errorJson("publish_failed", t.message ?: "Could not save the song in public storage.")
    }
  }

  /**
   * Android 8/9 only: direct shared-storage write into Music/Shubhu/... with
   * WRITE_EXTERNAL_STORAGE. Folders are created on demand, existing files are
   * never overwritten and the written size is verified before reporting ok.
   */
  private fun publishLegacy(
    ctx: Context,
    cleanTitle: String,
    safeName: String,
    mime: String,
    ext: String,
    folder: String,
    source: File,
  ): JSONObject {
    val perm = Manifest.permission.WRITE_EXTERNAL_STORAGE
    if (ContextCompat.checkSelfPermission(ctx.applicationContext, perm) != PackageManager.PERMISSION_GRANTED) {
      return errorJson("permission_denied", "Storage permission is not granted.")
    }
    return try {
      @Suppress("DEPRECATION")
      val musicDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
      val dir = File(musicDir, folder.removePrefix("Music/"))
      if (!dir.exists() && !dir.mkdirs() && !dir.exists()) {
        return errorJson("publish_failed", "Could not create Music/Shubhu/Downloads.")
      }
      val bytes = source.length()
      var displayName = "$safeName.$ext"
      var suffix = 2
      var dest = File(dir, displayName)
      while (dest.exists()) {
        if (dest.length() == bytes && digest(dest.inputStream()) == digest(source.inputStream())) {
          return JSONObject()
            .put("ok", true)
            .put("existing", true)
            .put("verified", true)
            .put("uri", Uri.fromFile(dest).toString())
            .put("relativePath", folder)
            .put("displayName", displayName)
            .put("publicPath", "Internal Storage/$folder$displayName")
            .put("bytes", bytes)
            .put("mimeType", mime)
        }
        if (suffix > 999) return errorJson("name_conflict", "Could not find a free file name in public Downloads.")
        displayName = "$safeName ($suffix).$ext"
        dest = File(dir, displayName)
        suffix += 1
      }
      if (!dest.createNewFile()) throw IOException("The public filename is already in use.")
      try {
        source.inputStream().use { input ->
          FileOutputStream(dest).use { out -> input.copyTo(out) }
        }
      } catch (t: Throwable) {
        runCatching { dest.delete() }
        throw t
      }
      if (!dest.exists() || dest.length() != bytes) {
        runCatching { dest.delete() }
        return errorJson("verify_failed", "The public copy could not be verified in Music/Shubhu/Downloads.")
      }
      runCatching { MediaScannerConnection.scanFile(ctx.applicationContext, arrayOf(dest.absolutePath), arrayOf(mime), null) }
      val publicPath = "Internal Storage/$folder$displayName"
      Log.i(TAG, "saved legacy public audio path=$publicPath bytes=$bytes")
      return JSONObject()
        .put("ok", true)
        .put("existing", false)
        .put("verified", true)
        .put("uri", Uri.fromFile(dest).toString())
        .put("relativePath", folder)
        .put("displayName", displayName)
        .put("publicPath", publicPath)
        .put("bytes", bytes)
        .put("mimeType", mime)
    } catch (t: Throwable) {
      Log.w(TAG, "legacy public audio save failed: ${t.javaClass.simpleName}: ${t.message}")
      return errorJson("publish_failed", t.message ?: "Could not save the song in public storage.")
    }
  }

  // MediaProvider can canonicalize MIME types (such as audio/x-m4a) while scanning.
  private fun sameFormat(requested: String, stored: String): Boolean {
    val extension = ShubhuPublicStorage.extensionForAudioMimeType(requested)
    return extension.isNotEmpty() && (extension == ShubhuPublicStorage.extensionForAudioMimeType(stored) ||
      (extension == "ogg" && stored.equals("audio/opus", ignoreCase = true)))
  }

  private fun verifyStored(
    resolver: android.content.ContentResolver,
    uri: Uri,
  ): JSONObject? {
    return try {
      val projection = arrayOf(
        MediaStore.Audio.Media._ID,
        MediaStore.Audio.Media.SIZE,
        MediaStore.Audio.Media.DISPLAY_NAME,
        MediaStore.Audio.Media.RELATIVE_PATH,
        MediaStore.Audio.Media.IS_PENDING,
        MediaStore.Audio.Media.MIME_TYPE,
      )
      resolver.query(uri, projection, null, null, null)?.use { c ->
        if (!c.moveToFirst() || c.getInt(4) != 0) return null
        val bytes = resolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: return null
        if (bytes <= 0) return null
        JSONObject()
          .put("id", c.getLong(0))
          .put("size", bytes)
          .put("displayName", c.getString(2) ?: "")
          .put("relativePath", c.getString(3) ?: "")
          .put("mimeType", c.getString(5) ?: "")
      }
    } catch (_: Throwable) {
      null
    }
  }

  /** Check an existing receipt without asking for read access to other apps' files. */
  fun hasPublicCopy(ctx: Context, value: String, bytes: Long): Boolean {
    if (bytes <= 0L) return false
    val uri = Uri.parse(value)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && uri.scheme == "file") {
      val root = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
      val path = uri.path ?: return false
      return runCatching {
        val file = File(path).canonicalFile
        file.path.startsWith(File(root, "Shubhu/Downloads").canonicalPath + "/") &&
          file.isFile && file.canRead() && file.length() == bytes
      }.getOrDefault(false)
    }
    if (uri.scheme != "content" || uri.authority != "media") return false
    val stored = verifyStored(ctx.contentResolver, uri) ?: return false
    return stored.optString("relativePath").startsWith("$ROOT/Downloads/") && stored.optLong("size") == bytes
  }

  /**
   * Future-ready bridge for copying an already stored offline download into a
   * public Music/Shubhu/<category>/... location. Downloads, Playlists, Liked
   * Songs and Podcasts can all use this without SAF.
   */
  fun publishOfflineCopy(
    ctx: Context,
    trackId: String,
    title: String,
    category: String,
    folder: String?,
    mimeType: String?,
  ): JSONObject {
    val safeId = trackId.trim().replace(Regex("[^A-Za-z0-9_.-]"), "_")
    if (safeId.isEmpty() || safeId.length > 200) return errorJson("invalid_track", "Invalid track id.")
    val file = File(File(ctx.applicationContext.filesDir, "offline-audio"), "$safeId.m4a")
    if (!file.exists() || file.length() < 1L) {
      return errorJson("not_found", "No downloaded offline copy was found for this song.")
    }
    val cat = ShubhuPublicStorage.sanitizeFolderName(category.trim().ifEmpty { "Downloads" }, "Downloads")
    if (cat.equals("Downloads", ignoreCase = true)) {
      return publishDownload(ctx, title, file, mimeType)
    }
    val subParts = folder.orEmpty().split('/')
      .map { ShubhuPublicStorage.sanitizeFolderName(it.trim(), "").trim() }
      .filter { it.isNotEmpty() }
    val relativeFolder = when {
      subParts.isNotEmpty() -> "$cat/${subParts.joinToString("/")}"
      else -> cat
    }
    return publishAudio(ctx, title, file, mimeType, relativeFolder)
  }

  // ── Managed lyrics sidecars (.lyrics.json) ────────────────────────────────
  // One sidecar sits next to the published audio in the same collection
  // folder. Every write is read back and verified before success is reported.

  private fun sidecarNameFor(displayName: String): String {
    val base = if (displayName.contains('.')) displayName.substringBeforeLast('.') else displayName
    return "$base.lyrics.json"
  }

  private fun audioLocationApi29(ctx: Context, audioUri: String, audioPath: String?): JSONObject? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
    return try {
      val uri = Uri.parse(audioUri)
      if (uri.scheme != "content" || uri.authority != "media") return null
      ctx.contentResolver.query(
        uri,
        arrayOf(MediaStore.Audio.Media.RELATIVE_PATH, MediaStore.Audio.Media.DISPLAY_NAME, MediaStore.MediaColumns.OWNER_PACKAGE_NAME),
        null, null, null,
      )?.use { c ->
        if (!c.moveToFirst()) return null
        val folder = c.getString(0) ?: ""
        val name = c.getString(1) ?: ""
        val owner = c.getString(2)
        if (!folder.startsWith("Music/Shubhu/Downloads/") || name.isEmpty()) return null
        if (!owner.isNullOrBlank() && owner != ctx.packageName) return null
        if (audioPath.isNullOrBlank() || !audioPath.endsWith(folder + name)) return null
        JSONObject()
          .put("folder", folder)
          .put("name", name)
          .put("sidecar", sidecarNameFor(name))
      }
    } catch (_: Throwable) { null }
  }

  private fun legacyAudioFile(audioUri: String, audioPath: String?): File? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return null
    return try {
      val uri = Uri.parse(audioUri)
      val path = if (uri.scheme == "file") uri.path else audioPath
      if (path.isNullOrBlank()) return null
      val file = File(path).canonicalFile
      @Suppress("DEPRECATION")
      val root = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "Shubhu/Downloads").canonicalFile
      if (!file.isFile || !file.path.startsWith(root.path + File.separator)) return null
      file
    } catch (_: Throwable) { null }
  }

  private fun querySidecarApi29(
    resolver: android.content.ContentResolver,
    folder: String,
    name: String,
  ): JSONObject? {
    val collection = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val selection = "${MediaStore.Files.FileColumns.RELATIVE_PATH} = ? AND ${MediaStore.Files.FileColumns.DISPLAY_NAME} = ?"
    return try {
      resolver.query(
        collection,
        arrayOf(
          MediaStore.Files.FileColumns._ID,
          MediaStore.Files.FileColumns.SIZE,
          MediaStore.Files.FileColumns.DISPLAY_NAME,
          MediaStore.Files.FileColumns.RELATIVE_PATH,
          MediaStore.MediaColumns.OWNER_PACKAGE_NAME,
          MediaStore.MediaColumns.IS_PENDING,
        ),
        selection, arrayOf(folder, name), null,
      )?.use { c ->
        if (!c.moveToFirst()) null else JSONObject()
          .put("id", c.getLong(0))
          .put("size", if (c.isNull(1)) -1L else c.getLong(1))
          .put("displayName", c.getString(2) ?: "")
          .put("relativePath", c.getString(3) ?: "")
          .put("owner", c.getString(4) ?: "")
          .put("pending", if (c.isNull(5)) 0 else c.getInt(5))
      }
    } catch (_: Throwable) { null }
  }

  @Synchronized
  fun writeLyricsSidecar(ctx: Context, audioUri: String, audioPath: String?, json: String): JSONObject {
    if (json.isBlank()) return errorJson("invalid_lyrics", "Lyrics file is empty.")
    val bytes = json.toByteArray(Charsets.UTF_8)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      val audio = legacyAudioFile(audioUri, audioPath)
        ?: return errorJson("not_managed", "Audio file is not a managed Shubhu download.")
      return try {
        val sidecar = File(audio.parentFile, sidecarNameFor(audio.name))
        FileOutputStream(sidecar, false).use { it.write(bytes) }
        val stored = sidecar.readText(Charsets.UTF_8)
        if (!sidecar.isFile || sidecar.length() != bytes.size.toLong() || stored != json) {
          return errorJson("verify_failed", "The lyrics file could not be verified.")
        }
        JSONObject()
          .put("ok", true)
          .put("verified", true)
          .put("uri", Uri.fromFile(sidecar).toString())
          .put("publicPath", "Internal Storage/Music/Shubhu/Downloads/${audio.parentFile?.name}/${sidecar.name}")
          .put("bytes", sidecar.length())
      } catch (t: Throwable) {
        errorJson("write_failed", t.message ?: "Could not write the lyrics file.")
      }
    }
    val location = audioLocationApi29(ctx, audioUri, audioPath)
      ?: return errorJson("not_managed", "Audio file is not a verified Shubhu download.")
    val folder = location.getString("folder") ?: ""
    val sidecarName = location.getString("sidecar") ?: return errorJson("invalid_lyrics", "Invalid sidecar name.")
    val resolver = ctx.contentResolver
    val collection = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    return try {
      val existing = querySidecarApi29(resolver, folder, sidecarName)
      if (existing != null) {
        val owner = existing.optString("owner", "")
        if (owner.isNotBlank() && owner != ctx.packageName) {
          return errorJson("not_managed", "Existing lyrics file belongs to another app.")
        }
        val existingUri = ContentUris.withAppendedId(collection, existing.optLong("id"))
        val same = existing.optLong("size", -1L) == bytes.size.toLong() && runCatching {
          resolver.openInputStream(existingUri)?.use { it.readBytes().toString(Charsets.UTF_8) == json }
        }.getOrDefault(false)
        if (!same) {
          resolver.openOutputStream(existingUri, "wt")?.use { it.write(bytes) }
            ?: return errorJson("write_failed", "Could not update the lyrics file.")
        }
        // Re-read the stored file before reporting success.
        val verified = runCatching {
          resolver.openInputStream(existingUri)?.use { it.readBytes().toString(Charsets.UTF_8) == json }
        }.getOrDefault(false)
        if (!verified) return errorJson("verify_failed", "The lyrics file could not be verified.")
        return JSONObject()
          .put("ok", true)
          .put("verified", true)
          .put("existing", same)
          .put("uri", existingUri.toString())
          .put("publicPath", "Internal Storage/$folder$sidecarName")
          .put("bytes", bytes.size)
      }
      val values = ContentValues().apply {
        put(MediaStore.Files.FileColumns.DISPLAY_NAME, sidecarName)
        put(MediaStore.Files.FileColumns.MIME_TYPE, "application/json")
        put(MediaStore.Files.FileColumns.RELATIVE_PATH, folder)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val uri = resolver.insert(collection, values)
        ?: return errorJson("publish_failed", "Android did not create the lyrics file.")
      try {
        val out = resolver.openOutputStream(uri, "w")
          ?: throw IOException("Could not open the lyrics file for writing.")
        out.use { it.write(bytes) }
        val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
      } catch (t: Throwable) {
        runCatching { resolver.delete(uri, null, null) }
        throw t
      }
      val stored = try {
        resolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) }
      } catch (_: Throwable) { null }
      if (stored != json) {
        runCatching { resolver.delete(uri, null, null) }
        return errorJson("verify_failed", "The lyrics file could not be verified in public storage.")
      }
      JSONObject()
        .put("ok", true)
        .put("verified", true)
        .put("existing", false)
        .put("uri", uri.toString())
        .put("publicPath", "Internal Storage/$folder$sidecarName")
        .put("bytes", bytes.size)
    } catch (t: Throwable) {
      Log.w(TAG, "lyrics sidecar write failed: ${t.javaClass.simpleName}: ${t.message}")
      errorJson("publish_failed", t.message ?: "Could not save the lyrics file in public storage.")
    }
  }

  fun readLyricsSidecar(ctx: Context, audioUri: String, audioPath: String?): JSONObject {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      val audio = legacyAudioFile(audioUri, audioPath)
        ?: return errorJson("not_managed", "Audio file is not a managed Shubhu download.")
      return try {
        val sidecar = File(audio.parentFile, sidecarNameFor(audio.name))
        if (!sidecar.isFile) return errorJson("not_found", "Lyrics file not found.")
        JSONObject()
          .put("ok", true)
          .put("verified", true)
          .put("content", sidecar.readText(Charsets.UTF_8))
      } catch (t: Throwable) {
        errorJson("read_failed", t.message ?: "Could not read the lyrics file.")
      }
    }
    val location = audioLocationApi29(ctx, audioUri, audioPath)
      ?: return errorJson("not_managed", "Audio file is not a verified Shubhu download.")
    val folder = location.getString("folder") ?: ""
    val sidecarName = location.getString("sidecar") ?: return errorJson("invalid_lyrics", "Invalid sidecar name.")
    return try {
      val resolver = ctx.contentResolver
      val existing = querySidecarApi29(resolver, folder, sidecarName)
        ?: return errorJson("not_found", "Lyrics file not found.")
      val uri = ContentUris.withAppendedId(MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), existing.optLong("id"))
      val content = resolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) }
        ?: return errorJson("read_failed", "Could not read the lyrics file.")
      JSONObject()
        .put("ok", true)
        .put("verified", true)
        .put("content", content)
        .put("publicPath", "Internal Storage/$folder$sidecarName")
    } catch (t: Throwable) {
      errorJson("read_failed", t.message ?: "Could not read the lyrics file.")
    }
  }

  fun deleteLyricsSidecar(ctx: Context, audioUri: String, audioPath: String?): JSONObject {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      val audio = legacyAudioFile(audioUri, audioPath)
        ?: return errorJson("not_managed", "Audio file is not a managed Shubhu download.")
      return try {
        val sidecar = File(audio.parentFile, sidecarNameFor(audio.name))
        val removed = !sidecar.exists() || sidecar.delete()
        if (removed) JSONObject().put("ok", true).toString() else errorJson("delete_failed", "Could not delete the lyrics file.")
      } catch (t: Throwable) {
        errorJson("delete_failed", t.message ?: "Could not delete the lyrics file.")
      }
    }
    val location = audioLocationApi29(ctx, audioUri, audioPath)
      ?: return errorJson("not_managed", "Audio file is not a verified Shubhu download.")
    val folder = location.getString("folder") ?: ""
    val sidecarName = location.getString("sidecar") ?: return errorJson("invalid_lyrics", "Invalid sidecar name.")
    return try {
      val resolver = ctx.contentResolver
      val existing = querySidecarApi29(resolver, folder, sidecarName)
        ?: return JSONObject().put("ok", true).toString()
      val owner = existing.optString("owner", "")
      if (owner.isNotBlank() && owner != ctx.packageName) {
        return errorJson("not_managed", "The lyrics file belongs to another app.")
      }
      val uri = ContentUris.withAppendedId(MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), existing.optLong("id"))
      val deleted = resolver.delete(uri, null, null)
      JSONObject().put("ok", deleted > 0).toString()
    } catch (t: Throwable) {
      errorJson("delete_failed", t.message ?: "Could not delete the lyrics file.")
    }
  }

  private fun buildRelativePath(relativeFolder: String): String {
    val segments = relativeFolder.split('/')
      .map { ShubhuPublicStorage.sanitizeFolderName(it.trim(), "").trim() }
      .filter { it.isNotEmpty() }
    val cleaned = segments.joinToString("/")
    return if (cleaned.isEmpty()) "$ROOT/" else "$ROOT/$cleaned/"
  }

  private fun findExisting(
    resolver: android.content.ContentResolver,
    collection: Uri,
    folder: String,
    displayName: String,
  ): JSONObject? {
    return try {
      val projection = arrayOf(MediaStore.Audio.Media._ID, MediaStore.Audio.Media.SIZE)
      val selection = "${MediaStore.Audio.Media.RELATIVE_PATH} = ? AND ${MediaStore.Audio.Media.DISPLAY_NAME} = ?"
      resolver.query(collection, projection, selection, arrayOf(folder, displayName), null)?.use { c ->
        if (c.moveToFirst()) {
          JSONObject()
            .put("id", c.getLong(0))
            .put("size", if (c.isNull(1)) -1L else c.getLong(1))
        } else {
          null
        }
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun errorJson(code: String, message: String): JSONObject =
    JSONObject()
      .put("ok", false)
      .put("errorCode", code)
      .put("error", message)
}

/**
 * Download publishing permission helper.
 *
 * Android 10+ (API 29+) publishes app-created audio through MediaStore without
 * any storage permission, so downloads never ask for one. Android 8/9 (API
 * 26-28) write into public Music/Shubhu/Downloads and need
 * WRITE_EXTERNAL_STORAGE, requested only when the user starts a download.
 */
object ShubhuDownloadAccess {
  private const val TAG = "ShubhuDownloadPerm"
  private const val PREFS = "shubhu_download_permission"
  private const val KEY_REQUESTED = "requested"
  private const val KEY_PERMANENT = "permanently_denied"

  const val STATUS_GRANTED = "granted"
  const val STATUS_REQUESTING = "requesting"
  const val STATUS_DENIED = "denied"
  const val STATUS_PERMANENTLY_DENIED = "permanently_denied"
  const val STATUS_NOT_REQUESTED = "not_requested"

  private val main = Handler(Looper.getMainLooper())
  @Volatile private var webViewRef: WeakReference<WebView>? = null
  @Volatile private var launcher: ActivityResultLauncher<String>? = null
  @Volatile private var requesting = false

  fun required(): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q

  fun permission(): String = Manifest.permission.WRITE_EXTERNAL_STORAGE

  fun registerLauncher(activityResultLauncher: ActivityResultLauncher<String>) {
    launcher = activityResultLauncher
  }

  fun attachWebView(webView: WebView) {
    webViewRef = WeakReference(webView)
  }

  private fun prefs(ctx: Context) =
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun isGranted(ctx: Context): Boolean =
    !required() ||
      ContextCompat.checkSelfPermission(ctx.applicationContext, permission()) ==
        PackageManager.PERMISSION_GRANTED

  private fun messageFor(status: String): String = when (status) {
    STATUS_GRANTED -> "Downloads are saved to Music/Shubhu/Downloads."
    STATUS_REQUESTING -> "Waiting for Android's storage permission result."
    STATUS_DENIED -> "Storage permission was denied. Downloads stay inside the app."
    STATUS_PERMANENTLY_DENIED ->
      "Storage permission is blocked. Allow it in Android Settings to save downloads to Music/Shubhu/Downloads."
    else -> "Storage permission is needed to save downloads to Music/Shubhu/Downloads."
  }

  private fun statusJson(activity: Activity?, ctx: Context): JSONObject {
    val app = ctx.applicationContext
    val p = prefs(app)
    val need = required()
    val perm = permission()
    val granted = isGranted(app)
    val requested = p.getBoolean(KEY_REQUESTED, false)
    val permanent = p.getBoolean(KEY_PERMANENT, false)
    val rationale = if (need && !granted && activity != null) {
      runCatching { ActivityCompat.shouldShowRequestPermissionRationale(activity, perm) }
        .getOrDefault(false)
    } else {
      false
    }
    val status: String = when {
      !need || granted -> STATUS_GRANTED
      requesting -> STATUS_REQUESTING
      permanent -> STATUS_PERMANENTLY_DENIED
      !requested -> STATUS_NOT_REQUESTED
      rationale -> STATUS_DENIED
      else -> STATUS_PERMANENTLY_DENIED
    }
    if (granted && need && (permanent || p.getString("last_status", null) != STATUS_GRANTED)) {
      p.edit().putBoolean(KEY_PERMANENT, false).putString("last_status", STATUS_GRANTED).apply()
    }
    if (p.getString("last_status", null) != status) {
      p.edit().putString("last_status", status).apply()
    }
    return JSONObject()
      .put("ok", true)
      .put("sdk", Build.VERSION.SDK_INT)
      .put("required", need)
      .put("granted", granted)
      .put("permission", if (need) perm else "")
      .put("status", status)
      .put("canRequest", need && !granted && status != STATUS_PERMANENTLY_DENIED)
      .put("canOpenSettings", need && !granted)
      .put("folder", ShubhuPublicDownloads.downloadsFolderLabel())
      .put("message", messageFor(status))
  }

  private fun notifyJs(json: JSONObject) {
    val wv = webViewRef?.get() ?: return
    val quoted = JSONObject.quote(json.toString())
    main.post {
      runCatching {
        wv.evaluateJavascript(
          "window.__shubhuDownloadPermission && window.__shubhuDownloadPermission($quoted)",
          null,
        )
      }
    }
  }

  fun statusFromBridge(activity: Activity): String {
    val json = statusJson(activity, activity.applicationContext)
    notifyJs(json)
    return json.toString()
  }

  fun onResume(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    notifyJs(statusJson(activity, activity.applicationContext))
  }

  fun requestFromBridge(activity: Activity): String {
    val ctx = activity.applicationContext
    val current = statusJson(activity, ctx)
    if (!required() || isGranted(ctx)) {
      notifyJs(current)
      return current.toString()
    }
    val status = current.optString("status")
    if (status == STATUS_PERMANENTLY_DENIED) {
      notifyJs(current)
      showSettingsDialog(activity)
      return current.toString()
    }
    if (requesting) return current.toString()

    requesting = true
    prefs(ctx).edit().putBoolean(KEY_REQUESTED, true).apply()
    val pending = statusJson(activity, ctx)
    notifyJs(pending)
    main.post {
      if (activity.isFinishing || activity.isDestroyed) {
        requesting = false
        return@post
      }
      if (isGranted(ctx)) {
        requesting = false
        notifyJs(statusJson(activity, ctx))
        return@post
      }
      val resultLauncher = launcher
      if (resultLauncher == null) {
        requesting = false
        Log.w(TAG, "download permission launcher is not registered")
        notifyJs(statusJson(activity, ctx))
        return@post
      }
      try {
        Log.i(TAG, "requesting Android runtime permission=${permission()} sdk=${Build.VERSION.SDK_INT}")
        resultLauncher.launch(permission())
      } catch (t: Throwable) {
        requesting = false
        Log.w(TAG, "download permission request failed: ${t.message}")
        notifyJs(statusJson(activity, ctx))
      }
    }
    return pending.toString()
  }

  fun onPermissionResult(activity: Activity, granted: Boolean) {
    requesting = false
    val ctx = activity.applicationContext
    val actual = isGranted(ctx)
    val p = prefs(ctx)
    if (actual) {
      p.edit().putBoolean(KEY_REQUESTED, true).putBoolean(KEY_PERMANENT, false).apply()
      Log.i(TAG, "download permission granted")
      notifyJs(statusJson(activity, ctx))
      return
    }
    val rationale = runCatching {
      ActivityCompat.shouldShowRequestPermissionRationale(activity, permission())
    }.getOrDefault(false)
    val permanent = !rationale
    p.edit().putBoolean(KEY_REQUESTED, true).putBoolean(KEY_PERMANENT, permanent).apply()
    Log.i(TAG, "download permission denied rationale=$rationale permanent=$permanent")
    notifyJs(statusJson(activity, ctx))
    if (permanent) showSettingsDialog(activity)
  }

  private fun showSettingsDialog(activity: Activity) {
    main.post {
      if (activity.isFinishing || activity.isDestroyed) return@post
      try {
        AlertDialog.Builder(activity)
          .setTitle("Storage access is off")
          .setMessage(
            "Android no longer shows the storage permission dialog. Open Settings and allow " +
              "storage for Shubhu to save downloads to Music/Shubhu/Downloads.",
          )
          .setPositiveButton("Open settings") { _, _ -> openAppSettings(activity) }
          .setNegativeButton("Cancel", null)
          .show()
      } catch (t: Throwable) {
        Log.w(TAG, "could not show download settings dialog: ${t.message}")
      }
    }
  }

  private fun openAppSettings(activity: Activity) {
    try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${activity.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(intent)
    } catch (t: Throwable) {
      Log.w(TAG, "could not open app settings: ${t.message}")
    }
  }
}
