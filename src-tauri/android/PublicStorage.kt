package com.shubhu.music.experimental

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import android.provider.DocumentsContract
import android.util.Log
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.lang.ref.WeakReference
import java.util.concurrent.Executors

/**
 * Public Music folder access for Shubhu, built on scoped storage + the
 * Storage Access Framework (SAF).
 *
 * Why SAF instead of a storage permission or MediaStore?
 *  - MediaStore can index media files, but it has no API for creating empty
 *    directories. Shubhu must create real, empty folders under
 *    Internal storage/Music/Shubhu so they are visible in Android File Manager.
 *  - ACTION_OPEN_DOCUMENT_TREE lets the user grant the app access to the public
 *    Music directory through Android's own picker. No READ/WRITE_EXTERNAL_STORAGE
 *    and no MANAGE_EXTERNAL_STORAGE permission is required on Android 10+.
 *  - takePersistableUriPermission keeps that access across app restarts, and
 *    DocumentsContract creates only missing directories inside the granted tree.
 *
 * This file is intentionally independent from the download manager; the next
 * phase can reuse [prepareChildFolder] / [sanitizeFolderName] /
 * [uniqueFolderName] / [extensionForAudioMimeType] to save files into these
 * folders without changing the storage access layer.
 */
object ShubhuPublicStorage {
  const val TAG = "ShubhuStorage"
  const val REQUEST_CODE_PICK_MUSIC = 9520
  const val ROOT_NAME = "Shubhu"
  val REQUIRED_FOLDERS = listOf("Playlists", "Liked Songs", "Downloads", "Podcasts")

  const val STATUS_READY = "ready"
  const val STATUS_NEEDS_ACCESS = "needs_access"
  const val STATUS_REQUESTING = "requesting"
  const val STATUS_CANCELLED = "cancelled"
  const val STATUS_DENIED = "denied"
  const val STATUS_REVOKED = "revoked"
  const val STATUS_INVALID_LOCATION = "invalid_location"
  const val STATUS_INSUFFICIENT_STORAGE = "insufficient_storage"
  const val STATUS_ERROR = "error"

  private const val PREFS = "shubhu_public_storage"
  private const val KEY_TREE_URI = "tree_uri"
  private const val KEY_ASKED = "asked_once"
  private const val KEY_WAS_GRANTED = "was_granted"
  private const val KEY_LAST_STATUS = "last_status"
  private const val KEY_LAST_ERROR = "last_error"
  private const val MIN_FREE_BYTES = 256L * 1024L
  private const val MUSIC_DOC_ID = "primary:Music"
  private const val RAW_MUSIC_DOC_ID = "raw:/storage/emulated/0/Music"

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  @Volatile private var webViewRef: WeakReference<WebView>? = null
  @Volatile private var dialogShowing = false
  @Volatile private var pickerInFlight = false

  private enum class MusicTreeKind { MUSIC, MUSIC_SHUBHU, INVALID }

  private data class ChildEntry(val docId: String, val isDirectory: Boolean)

  private data class StorageResult(
    val ok: Boolean,
    val status: String,
    val message: String,
    val error: String? = null,
    val paths: List<String> = emptyList(),
    val created: List<String> = emptyList(),
    val existing: List<String> = emptyList(),
  )

  private class StorageFailure(val status: String, message: String) : Exception(message)

  private fun prefs(ctx: Context) =
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun attachWebView(webView: WebView) {
    webViewRef = WeakReference(webView)
  }

  private fun notifyJs(json: JSONObject) {
    val wv = webViewRef?.get() ?: return
    val quoted = JSONObject.quote(json.toString())
    main.post {
      runCatching {
        wv.evaluateJavascript(
          "window.__shubhuStorageStatus && window.__shubhuStorageStatus($quoted)",
          null,
        )
      }
    }
  }

  private fun publish(ctx: Context, json: JSONObject) {
    Log.i(
      TAG,
      "status=${json.optString("status")} created=${json.optJSONArray("created")} " +
        "error=${json.optString("error")}",
    )
    notifyJs(json)
  }

  // ── Launch / restart handling ───────────────────────────────────────────

  /**
   * Called once when MainActivity starts. Reuses persisted access silently when
   * it is still valid; otherwise shows the short explanation and asks at most
   * once automatically. A later explicit request can always call
   * [requestFromBridge] without waiting for a restart.
   */
  fun onLaunch(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    worker.execute {
      val ctx = activity.applicationContext
      val p = prefs(ctx)
      val saved = p.getString(KEY_TREE_URI, null)
      if (!saved.isNullOrBlank()) {
        val uri = Uri.parse(saved)
        if (hasPersistedAccess(ctx, uri)) {
          val json = ensureAndStore(ctx)
          publish(ctx, json)
          if (json.optString("status") == STATUS_REVOKED) {
            val retry = p.getBoolean(KEY_ASKED, false)
            if (!retry) {
              p.edit().putBoolean(KEY_ASKED, true).apply()
              main.post {
                if (!activity.isFinishing && !activity.isDestroyed) {
                  showExplanationAndPicker(activity)
                }
              }
            }
          }
          return@execute
        }

        // The persisted tree permission was revoked or released.
        val wasGranted = p.getBoolean(KEY_WAS_GRANTED, false)
        p.edit().remove(KEY_TREE_URI).putBoolean(KEY_WAS_GRANTED, false).apply()
        if (wasGranted) {
          // One fresh explanation after a real revocation, never a loop.
          p.edit().putBoolean(KEY_ASKED, false).apply()
        }
        val revoked = nonReadyJson(
          ctx,
          STATUS_REVOKED,
          "Access to the Music folder was revoked. Please choose Internal storage > Music again.",
        )
        publish(ctx, revoked)
        if (!wasGranted) return@execute
      }

      val asked = p.getBoolean(KEY_ASKED, false)
      if (!asked) {
        p.edit().putBoolean(KEY_ASKED, true).apply()
        main.post {
          if (!activity.isFinishing && !activity.isDestroyed) {
            showExplanationAndPicker(activity)
          }
        }
      } else {
        publish(ctx, currentNonReadyJson(ctx))
      }
    }
  }

  // ── Explicit request (JS bridge / future UI) ────────────────────────────

  /**
   * Called by window.ShubhuNative.requestPublicStorageAccess(). If access is
   * already valid the folder structure is verified and returned; otherwise the
   * explanation + Android folder picker are shown. Native UI is untouched.
   */
  fun requestFromBridge(activity: Activity): String {
    return try {
      val ctx = activity.applicationContext
      val p = prefs(ctx)
      val saved = p.getString(KEY_TREE_URI, null)
      if (!saved.isNullOrBlank() && hasPersistedAccess(ctx, Uri.parse(saved))) {
        val json = ensureAndStore(ctx)
        publish(ctx, json)
        return json.toString()
      }
      if (!saved.isNullOrBlank()) {
        // Stale/revoked saved tree: clear it so the picker can grant a new one.
        p.edit().remove(KEY_TREE_URI).putBoolean(KEY_WAS_GRANTED, false).apply()
      }
      p.edit().putBoolean(KEY_ASKED, true).apply()
      main.post {
        if (!activity.isFinishing && !activity.isDestroyed) {
          showExplanationAndPicker(activity)
        }
      }
      nonReadyJson(ctx, STATUS_REQUESTING, "Opening the Android folder picker…").toString()
    } catch (t: Throwable) {
      nonReadyJson(activity.applicationContext, STATUS_ERROR, t.message ?: "Could not open the Music folder picker.").toString()
    }
  }

  // ── Status (JS bridge) ──────────────────────────────────────────────────

  /** Returns the current state, verifying/creating missing folders when access is valid. */
  fun status(ctx: Context): String {
    return try {
      val app = ctx.applicationContext
      val p = prefs(app)
      val saved = p.getString(KEY_TREE_URI, null)
      if (!saved.isNullOrBlank()) {
        val uri = Uri.parse(saved)
        if (hasPersistedAccess(app, uri)) {
          val json = ensureAndStore(app)
          publish(app, json)
          return json.toString()
        }
        val wasGranted = p.getBoolean(KEY_WAS_GRANTED, false)
        p.edit().remove(KEY_TREE_URI).putBoolean(KEY_WAS_GRANTED, false).apply()
        if (wasGranted) p.edit().putBoolean(KEY_ASKED, false).apply()
        val msg = "Access to the Music folder was revoked. Please choose Internal storage > Music again."
        p.edit().putString(KEY_LAST_STATUS, STATUS_REVOKED).putString(KEY_LAST_ERROR, msg).apply()
        return nonReadyJson(app, STATUS_REVOKED, msg).toString()
      }
      currentNonReadyJson(app).toString()
    } catch (t: Throwable) {
      nonReadyJson(ctx.applicationContext, STATUS_ERROR, t.message ?: "Could not read storage status.").toString()
    }
  }

  // ── Explanation dialog + real Android folder picker ─────────────────────

  private fun showExplanationAndPicker(activity: Activity) {
    if (dialogShowing || pickerInFlight) return
    if (activity.isFinishing || activity.isDestroyed) return
    dialogShowing = true
    try {
      AlertDialog.Builder(activity)
        .setTitle("Choose your Music folder")
        .setMessage(
          "Shubhu keeps downloaded songs, playlists and podcasts in a \"Shubhu\" folder " +
            "inside your phone's public Music folder so you can open them in File Manager.\n\n" +
            "Android does not need a storage permission for this. On the next screen open " +
            "Internal storage > Music and tap \"Use this folder\", then allow access. " +
            "If Music/Shubhu already exists and the picker will not select Music itself, " +
            "choose Music/Shubhu instead. Existing files are never changed or deleted.",
        )
        .setPositiveButton("Open Music folder") { _, _ ->
          dialogShowing = false
          launchMusicPicker(activity)
        }
        .setNegativeButton("Not now") { _, _ ->
          dialogShowing = false
          publishNonReady(
            activity.applicationContext,
            STATUS_CANCELLED,
            "Music folder access was skipped. Shubhu will not ask again automatically.",
          )
        }
        .setOnCancelListener {
          dialogShowing = false
          publishNonReady(
            activity.applicationContext,
            STATUS_CANCELLED,
            "Music folder access was skipped. Shubhu will not ask again automatically.",
          )
        }
        .setOnDismissListener { dialogShowing = false }
        .show()
    } catch (t: Throwable) {
      dialogShowing = false
      publishNonReady(
        activity.applicationContext,
        STATUS_ERROR,
        t.message ?: "Could not show the Music folder explanation.",
      )
    }
  }

  private fun launchMusicPicker(activity: Activity) {
    if (pickerInFlight) return
    if (activity.isFinishing || activity.isDestroyed) return
    pickerInFlight = true
    val base = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(
        Intent.FLAG_GRANT_READ_URI_PERMISSION or
          Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
          Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
          Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
      )
    }
    // Guide Android's DocumentsUI straight to Internal storage/Music. If a
    // vendor picker rejects that hint, fall back to the plain system picker.
    val withInitial = Intent(base).putExtra(
      "android.provider.extra.INITIAL_URI",
      DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", MUSIC_DOC_ID),
    )
    try {
      activity.startActivityForResult(withInitial, REQUEST_CODE_PICK_MUSIC)
    } catch (_: Throwable) {
      try {
        activity.startActivityForResult(base, REQUEST_CODE_PICK_MUSIC)
      } catch (t: Throwable) {
        pickerInFlight = false
        publishNonReady(
          activity.applicationContext,
          STATUS_ERROR,
          t.message ?: "No Android folder picker is available on this device.",
        )
      }
    }
  }

  // ── Folder picker result ────────────────────────────────────────────────

  fun handleActivityResult(
    activity: Activity,
    requestCode: Int,
    resultCode: Int,
    data: Intent?,
  ): Boolean {
    if (requestCode != REQUEST_CODE_PICK_MUSIC) return false
    pickerInFlight = false
    val ctx = activity.applicationContext
    val p = prefs(ctx)

    if (resultCode != Activity.RESULT_OK) {
      publishNonReady(
        ctx,
        STATUS_CANCELLED,
        "No folder was selected. Shubhu will not ask again automatically.",
      )
      return true
    }

    val uri = if (data == null) null else data.data
    if (data == null || uri == null) {
      publishNonReady(ctx, STATUS_DENIED, "Android did not return access to the selected folder.")
      return true
    }

    val takeFlags = data.flags and (
      Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    )
    if ((takeFlags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) {
      publishNonReady(ctx, STATUS_DENIED, "Android did not grant write access to the selected folder.")
      return true
    }
    try {
      activity.contentResolver.takePersistableUriPermission(uri, takeFlags)
    } catch (t: Throwable) {
      publishNonReady(ctx, STATUS_DENIED, "Android did not allow lasting access to the selected folder.")
      return true
    }
    if (!hasPersistedAccess(ctx, uri)) {
      publishNonReady(ctx, STATUS_DENIED, "Android did not keep access to the selected folder.")
      return true
    }

    val treeDocId = try {
      DocumentsContract.getTreeDocumentId(uri)
    } catch (_: Throwable) {
      null
    }
    if (treeDocId == null || classifyMusicTree(treeDocId) == MusicTreeKind.INVALID) {
      runCatching { activity.contentResolver.releasePersistableUriPermission(uri, takeFlags) }
      val msg = "Please choose Internal storage > Music (or Music/Shubhu). Nothing was created or changed."
      publishNonReady(ctx, STATUS_INVALID_LOCATION, msg)
      showToast(activity, msg)
      return true
    }

    // Valid Music (or Music/Shubhu) tree: keep it across restarts and build the
    // required directory structure. Never delete or overwrite anything.
    p.edit().putString(KEY_TREE_URI, uri.toString()).putBoolean(KEY_ASKED, true).apply()
    worker.execute {
      val json = ensureAndStore(ctx)
      publish(ctx, json)
      if (json.optBoolean("ok")) {
        showToast(activity, json.optString("message", "Music/Shubhu is ready."))
      } else {
        showToast(activity, json.optString("message", "Could not prepare Music/Shubhu."))
      }
    }
    return true
  }

  private fun showToast(activity: Activity, message: String) {
    if (message.isBlank()) return
    main.post {
      runCatching {
        android.widget.Toast.makeText(
          activity.applicationContext,
          message,
          android.widget.Toast.LENGTH_LONG,
        ).show()
      }
    }
  }

  // ── Directory creation (reusable) ───────────────────────────────────────

  /**
   * Creates the exact public structure, reusing folders that already exist:
   *
   * Internal storage/Music/Shubhu/
   *   Playlists/
   *   Liked Songs/
   *   Downloads/
   *   Podcasts/
   *
   * No example songs, playlist folders or podcast folders are created.
   */
  @Synchronized
  private fun ensureAndStore(ctx: Context): JSONObject {
    val p = prefs(ctx)
    val res = ensureStructureLocked(ctx)
    if (res.ok) {
      p.edit()
        .putBoolean(KEY_WAS_GRANTED, true)
        .putString(KEY_LAST_STATUS, STATUS_READY)
        .remove(KEY_LAST_ERROR)
        .apply()
    } else {
      if (res.status == STATUS_REVOKED) {
        p.edit()
          .remove(KEY_TREE_URI)
          .putBoolean(KEY_WAS_GRANTED, false)
          .putBoolean(KEY_ASKED, false)
          .apply()
      }
      p.edit()
        .putString(KEY_LAST_STATUS, res.status)
        .putString(KEY_LAST_ERROR, res.message)
        .apply()
    }
    return resultJson(ctx, res)
  }

  private fun ensureStructureLocked(ctx: Context): StorageResult {
    val p = prefs(ctx)
    val saved = p.getString(KEY_TREE_URI, null)
    if (saved.isNullOrBlank()) {
      return StorageResult(
        false, STATUS_NEEDS_ACCESS,
        "Choose Internal storage > Music so Shubhu can create its folders.",
      )
    }
    val treeUri = Uri.parse(saved)
    if (!hasPersistedAccess(ctx, treeUri)) {
      return StorageResult(
        false, STATUS_REVOKED,
        "Access to the Music folder was revoked. Please choose Internal storage > Music again.",
      )
    }

    val treeDocId = try {
      DocumentsContract.getTreeDocumentId(treeUri)
    } catch (e: SecurityException) {
      return StorageResult(
        false, STATUS_REVOKED,
        "Access to the Music folder was revoked. Please choose Internal storage > Music again.",
      )
    } catch (t: Throwable) {
      return StorageResult(
        false, STATUS_ERROR,
        "Android could not read the selected folder. Please choose Internal storage > Music again.",
      )
    }

    val kind = classifyMusicTree(treeDocId)
    if (kind == MusicTreeKind.INVALID) {
      return StorageResult(
        false, STATUS_INVALID_LOCATION,
        "The saved folder is not Internal storage/Music. Please choose the Music folder again.",
      )
    }
    if (kind == MusicTreeKind.MUSIC_SHUBHU && !isExistingDirectory(ctx, treeUri, treeDocId)) {
      return StorageResult(
        false, STATUS_REVOKED,
        "The selected Shubhu folder no longer exists. Please choose Internal storage > Music again.",
      )
    }

    val created = ArrayList<String>()
    val existing = ArrayList<String>()
    val rootPath = "Music/$ROOT_NAME"
    val allPaths = listOf(rootPath) + REQUIRED_FOLDERS.map { "$rootPath/$it" }

    try {
      val parentDocId: String
      if (kind == MusicTreeKind.MUSIC) {
        parentDocId = treeDocId
      } else {
        // User selected Music/Shubhu directly; its parent tree is still the
        // Shubhu folder, so the four required children go below it.
        parentDocId = treeDocId
      }

      val rootDocId: String = if (kind == MusicTreeKind.MUSIC) {
        ensureChildDirectory(
          ctx, treeUri, parentDocId, ROOT_NAME, rootPath, created, existing,
        )
      } else {
        existing.add(rootPath)
        treeDocId
      }

      for (folder in REQUIRED_FOLDERS) {
        ensureChildDirectory(
          ctx, treeUri, rootDocId, folder, "$rootPath/$folder", created, existing,
        )
      }

      return StorageResult(
        ok = true,
        status = STATUS_READY,
        message = "Music/$ROOT_NAME is ready in Internal storage.",
        paths = allPaths,
        created = created,
        existing = existing,
      )
    } catch (f: StorageFailure) {
      return StorageResult(
        ok = false,
        status = f.status,
        message = f.message ?: "Could not prepare Music/$ROOT_NAME.",
        error = f.message,
        paths = allPaths,
        created = created,
        existing = existing,
      )
    } catch (e: SecurityException) {
      return StorageResult(
        ok = false,
        status = STATUS_REVOKED,
        message = "Access to the Music folder was revoked. Please choose Internal storage > Music again.",
        error = e.message,
        paths = allPaths,
        created = created,
        existing = existing,
      )
    } catch (t: Throwable) {
      val status = if (isLowOnSpace(ctx) || looksLikeNoSpace(t)) {
        STATUS_INSUFFICIENT_STORAGE
      } else {
        STATUS_ERROR
      }
      val msg = if (status == STATUS_INSUFFICIENT_STORAGE) {
        "Not enough free storage to create the Shubhu folders."
      } else {
        "Could not create the Shubhu folders: ${t.message ?: t.javaClass.simpleName}"
      }
      return StorageResult(
        ok = false,
        status = status,
        message = msg,
        error = msg,
        paths = allPaths,
        created = created,
        existing = existing,
      )
    }
  }

  private fun ensureChildDirectory(
    ctx: Context,
    treeUri: Uri,
    parentDocId: String,
    name: String,
    path: String,
    created: MutableList<String>,
    existing: MutableList<String>,
  ): String {
    val found = findChild(ctx, treeUri, parentDocId, name)
    if (found != null) {
      if (!found.isDirectory) {
        throw StorageFailure(
          STATUS_ERROR,
          "A file named \"$name\" already exists at $path. Nothing was changed or overwritten.",
        )
      }
      existing.add(path)
      return found.docId
    }

    if (isLowOnSpace(ctx)) {
      throw StorageFailure(
        STATUS_INSUFFICIENT_STORAGE,
        "Not enough free storage to create $path.",
      )
    }

    val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
    val newUri = try {
      DocumentsContract.createDocument(
        ctx.contentResolver,
        parentUri,
        DocumentsContract.Document.MIME_TYPE_DIR,
        name,
      )
    } catch (t: Throwable) {
      if (looksLikeNoSpace(t) || isLowOnSpace(ctx)) {
        throw StorageFailure(
          STATUS_INSUFFICIENT_STORAGE,
          "Not enough free storage to create $path.",
        )
      }
      throw StorageFailure(
        STATUS_ERROR,
        "Android could not create $path (${t.message ?: t.javaClass.simpleName}).",
      )
    } ?: throw StorageFailure(STATUS_ERROR, "Android could not create $path.")

    val newDocId = runCatching { DocumentsContract.getDocumentId(newUri) }.getOrNull()
    if (!newDocId.isNullOrBlank()) {
      created.add(path)
      return newDocId
    }

    // Some providers return an opaque URI; verify by listing the parent again.
    val again = findChild(ctx, treeUri, parentDocId, name)
    if (again != null && again.isDirectory) {
      created.add(path)
      return again.docId
    }
    throw StorageFailure(STATUS_ERROR, "Android could not verify the folder $path.")
  }

  private fun findChild(
    ctx: Context,
    treeUri: Uri,
    parentDocId: String,
    displayName: String,
  ): ChildEntry? {
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
    )
    val cursor = ctx.contentResolver.query(childrenUri, projection, null, null, null)
      ?: throw StorageFailure(
        STATUS_ERROR,
        "Android could not read the selected folder. Check that the Music folder still exists.",
      )
    var conflict: ChildEntry? = null
    cursor.use { c ->
      while (c.moveToNext()) {
        val docId = c.getString(0) ?: continue
        val name = c.getString(1) ?: continue
        if (name != displayName) continue
        val isDir = c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR
        if (isDir) return ChildEntry(docId, true)
        if (conflict == null) conflict = ChildEntry(docId, false)
      }
    }
    return conflict
  }

  private fun isExistingDirectory(ctx: Context, treeUri: Uri, docId: String): Boolean {
    return try {
      val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
      val projection = arrayOf(DocumentsContract.Document.COLUMN_MIME_TYPE)
      ctx.contentResolver.query(docUri, projection, null, null, null)?.use { c ->
        c.moveToFirst() && c.getString(0) == DocumentsContract.Document.MIME_TYPE_DIR
      } ?: false
    } catch (_: Throwable) {
      false
    }
  }

  private fun hasPersistedAccess(ctx: Context, uri: Uri): Boolean {
    return try {
      ctx.contentResolver.persistedUriPermissions.any {
        it.uri == uri && it.isReadPermission && it.isWritePermission
      }
    } catch (_: Throwable) {
      false
    }
  }

  private fun isLowOnSpace(ctx: Context): Boolean {
    return try {
      val dir = ctx.getExternalFilesDir(null) ?: ctx.filesDir
      StatFs(dir.absolutePath).availableBytes < MIN_FREE_BYTES
    } catch (_: Throwable) {
      false
    }
  }

  private fun looksLikeNoSpace(t: Throwable): Boolean {
    val text = (t.message ?: "") + " " + (t.cause?.message ?: "")
    return Regex("(?i)(enospc|no space|not enough space|disk full|storage full)").containsMatchIn(text)
  }

  // ── Reusable future helpers (not used for downloads yet) ────────────────

  /**
   * Finds or creates one child folder below the already-granted Shubhu tree.
   * Future playlist / liked-song / individual-song / podcast download code can
   * call this without touching permission handling. Invalid or duplicate names
   * are made safe without overwriting existing folders or files.
   */
  internal fun prepareChildFolder(
    ctx: Context,
    parentDocId: String,
    rawName: String,
    fallbackName: String,
  ): String? {
    val p = prefs(ctx)
    val saved = p.getString(KEY_TREE_URI, null) ?: return null
    val treeUri = Uri.parse(saved)
    if (!hasPersistedAccess(ctx, treeUri)) return null
    val safeBase = sanitizeFolderName(rawName, fallbackName)
    val existingNames = listChildNames(ctx, treeUri, parentDocId)
    val safeName = uniqueFolderName(safeBase, existingNames)
    val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
    val created = DocumentsContract.createDocument(
      ctx.contentResolver,
      parentUri,
      DocumentsContract.Document.MIME_TYPE_DIR,
      safeName,
    ) ?: return null
    return DocumentsContract.getDocumentId(created)
  }

  private fun listChildNames(ctx: Context, treeUri: Uri, parentDocId: String): Set<String> {
    val out = LinkedHashSet<String>()
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val projection = arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
    ctx.contentResolver.query(childrenUri, projection, null, null, null)?.use { c ->
      while (c.moveToNext()) {
        c.getString(0)?.let { out.add(it) }
      }
    }
    return out
  }

  /** Converts a playlist / song / podcast title into one safe folder name. */
  internal fun sanitizeFolderName(raw: String, fallback: String = "Untitled"): String {
    val cleaned = raw
      .replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001F\\u007F]"), " ")
      .replace(Regex("\\s+"), " ")
      .trim()
      .trimEnd('.', ' ')
      .take(80)
      .trim()
    if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") return fallback
    val reserved = setOf(
      "CON", "PRN", "AUX", "NUL",
      "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
      "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    )
    return if (cleaned.uppercase() in reserved) "${cleaned}_" else cleaned
  }

  /** Avoids duplicate folder names (case-insensitively) by adding " (2)", " (3)", … */
  internal fun uniqueFolderName(base: String, existingNames: Set<String>): String {
    val taken = existingNames.map { it.lowercase() }.toSet()
    if (base.lowercase() !in taken) return base
    for (i in 2..999) {
      val candidate = "$base ($i)"
      if (candidate.lowercase() !in taken) return candidate
    }
    return "$base (${System.currentTimeMillis()})"
  }

  /**
   * Correct file extension from the actual audio container MIME type. Returns
   * an empty string for unknown containers so callers never label a file with
   * the wrong extension.
   */
  internal fun extensionForAudioMimeType(mimeType: String?): String {
    return when (mimeType?.substringBefore(';')?.trim()?.lowercase()) {
      "audio/mp4", "audio/x-m4a", "audio/m4a" -> "m4a"
      "audio/webm" -> "webm"
      "audio/ogg", "application/ogg" -> "ogg"
      "audio/opus" -> "opus"
      "audio/mpeg", "audio/mp3" -> "mp3"
      "audio/aac", "audio/aacp" -> "aac"
      "audio/flac", "audio/x-flac" -> "flac"
      "audio/wav", "audio/x-wav", "audio/wave" -> "wav"
      else -> ""
    }
  }

  // ── Tree classification + JSON ──────────────────────────────────────────

  private fun classifyMusicTree(treeDocId: String): MusicTreeKind {
    val id = treeDocId.trim().trimEnd('/')
    val musicIds = listOf(MUSIC_DOC_ID, RAW_MUSIC_DOC_ID)
    if (musicIds.any { id == it }) return MusicTreeKind.MUSIC
    if (musicIds.any { id == "$it/$ROOT_NAME" }) return MusicTreeKind.MUSIC_SHUBHU
    return MusicTreeKind.INVALID
  }

  private fun currentNonReadyJson(ctx: Context): JSONObject {
    val p = prefs(ctx)
    val stored = p.getString(KEY_LAST_STATUS, null)
    val allowed = setOf(
      STATUS_NEEDS_ACCESS, STATUS_CANCELLED, STATUS_DENIED, STATUS_REVOKED,
      STATUS_INVALID_LOCATION, STATUS_INSUFFICIENT_STORAGE, STATUS_ERROR,
    )
    val status = if (stored in allowed) stored!! else STATUS_NEEDS_ACCESS
    val message = p.getString(KEY_LAST_ERROR, null)
      ?: "Choose Internal storage > Music so Shubhu can create its folders."
    return nonReadyJson(ctx, status, message)
  }

  private fun publishNonReady(ctx: Context, status: String, message: String) {
    prefs(ctx).edit()
      .putString(KEY_LAST_STATUS, status)
      .putString(KEY_LAST_ERROR, message)
      .apply()
    publish(ctx, nonReadyJson(ctx, status, message))
  }

  private fun resultJson(ctx: Context, res: StorageResult): JSONObject {
    val p = prefs(ctx)
    val out = JSONObject()
      .put("ok", res.ok)
      .put("status", res.status)
      .put("granted", res.ok)
      .put("persisted", res.ok)
      .put("needsPermission", !res.ok)
      .put("traditionalPermissionRequired", false)
      .put("sdk", Build.VERSION.SDK_INT)
      .put("asked", p.getBoolean(KEY_ASKED, false))
      .put("rootFolder", "Music/$ROOT_NAME")
      .put("androidFolder", "Internal storage/Music/$ROOT_NAME")
      .put("folders", JSONArray(res.paths))
      .put("created", JSONArray(res.created))
      .put("existing", JSONArray(res.existing))
      .put("message", res.message)
    if (!res.error.isNullOrBlank()) out.put("error", res.error)
    return out
  }

  private fun nonReadyJson(ctx: Context, status: String, message: String): JSONObject {
    val p = prefs(ctx)
    val out = JSONObject()
      .put("ok", false)
      .put("status", status)
      .put("granted", false)
      .put("persisted", false)
      .put("needsPermission", status != STATUS_REQUESTING)
      .put("traditionalPermissionRequired", false)
      .put("sdk", Build.VERSION.SDK_INT)
      .put("asked", p.getBoolean(KEY_ASKED, false))
      .put("rootFolder", "Music/$ROOT_NAME")
      .put("androidFolder", "Internal storage/Music/$ROOT_NAME")
      .put("folders", JSONArray())
      .put("created", JSONArray())
      .put("existing", JSONArray())
      .put("message", message)
    if (status != STATUS_NEEDS_ACCESS && status != STATUS_REQUESTING) {
      out.put("error", message)
    }
    return out
  }
}
