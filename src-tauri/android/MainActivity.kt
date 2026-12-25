package com.shubhu.music

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.nativeaudio.NativeAudioRuntime
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val NATIVE_TAG = "ShubhuNative"

class MainActivity : TauriActivity() {
  private var shubhuWebView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    shubhuWebView = webView
    // Direct JS bridge for background audio. It bypasses Tauri IPC/ACL limits
    // and resolves YouTube stream URLs from the phone's own IP address.
    webView.addJavascriptInterface(ShubhuNativeBridge(this), "ShubhuNative")
    Log.i(NATIVE_TAG, "onWebViewCreate: ShubhuNative bridge attached")
  }

  private fun keepWebViewAlive() {
    shubhuWebView?.onResume()
    shubhuWebView?.resumeTimers()
  }

  override fun onPause() {
    super.onPause()
    // WryActivity pauses WebView timers when the activity pauses. The native
    // Media3 player keeps playing in the background, and the web layer must
    // keep running too so state polling, song-end auto-advance and the queue
    // stay alive while minimized or on the lock screen.
    keepWebViewAlive()
  }

  override fun onStop() {
    super.onStop()
    // Same keep-alive after the activity is fully hidden (screen off / app
    // switched), so background playback and queue auto-advance keep working.
    keepWebViewAlive()
  }

  override fun onResume() {
    super.onResume()
    keepWebViewAlive()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Allow chrome://inspect over USB (adb) so the WebView state can be
    // inspected while debugging the app on a real device.
    WebView.setWebContentsDebuggingEnabled(true)
    // Shubhu is always dark: keep status/navigation icons light on a dark bar.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)

    // Android WebViews older than Chromium 140 report env(safe-area-inset-*)
    // as 0 even in edge-to-edge mode, so the web UI slid under the status bar
    // / notification row. Reserve the system-bar + display-cutout space
    // natively so every screen stays below it, and consume the insets so the
    // web layer does not add the safe area a second time.
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(Color.parseColor("#0B0812"))
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }
}

/**
 * Small synchronous bridge exposed to the remote web app as window.ShubhuNative.
 * It calls the Media3 runtime from the native-audio plugin directly and
 * resolves audio URLs with the phone's network (no CORS, no datacenter bot check).
 * It also downloads audio files on the phone itself for offline storage.
 */
class ShubhuNativeBridge(private val activity: Activity) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val appContext: Context get() = activity.applicationContext

  private data class StreamPick(
    val url: String,
    val mimeType: String,
    val bitrate: Double,
    val itag: Int,
  )

  private class DownloadState {
    @Volatile var status: String = "running"
    @Volatile var loaded: Long = 0L
    @Volatile var total: Long = 0L
    @Volatile var mimeType: String = "audio/mp4"
    @Volatile var error: String? = null
    @Volatile var cancelled: Boolean = false
    @Volatile var file: File? = null
    @Volatile var connection: HttpURLConnection? = null
  }

  private val downloads = ConcurrentHashMap<String, DownloadState>()
  private val downloadPool = Executors.newFixedThreadPool(2)

  @Volatile private var wakeLock: PowerManager.WakeLock? = null

  private fun ok(state: JSONObject): String =
    JSONObject().put("ok", true).put("state", state).toString()

  private fun fail(message: String): String =
    JSONObject().put("ok", false).put("error", message).toString()

  private fun stateJson(): JSONObject {
    val s = NativeAudioRuntime.getState(appContext)
    val obj = JSONObject()
      .put("status", s.status)
      .put("currentTime", s.currentTime)
      .put("duration", s.duration)
      .put("isPlaying", s.isPlaying)
      .put("buffering", s.buffering)
      .put("rate", s.rate)
    if (!s.error.isNullOrBlank()) obj.put("error", s.error)
    return obj
  }

  private fun onMain(block: () -> String): String {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return try {
        block()
      } catch (t: Throwable) {
        fail(t.message ?: "Native audio error")
      }
    }
    var result = fail("Native audio timed out")
    val latch = CountDownLatch(1)
    mainHandler.post {
      try {
        result = block()
      } catch (t: Throwable) {
        result = fail(t.message ?: "Native audio error")
      } finally {
        latch.countDown()
      }
    }
    latch.await(6, TimeUnit.SECONDS)
    return result
  }

  private fun hasNotificationPermission(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
    return ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun requestNotificationPermission() {
    if (hasNotificationPermission()) return
    try {
      ActivityCompat.requestPermissions(
        activity,
        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
        9513,
      )
    } catch (_: Throwable) {
      // Permission dialog is best effort; playback still works without it.
    }
  }

  private fun acquireWakeLock() {
    try {
      var lock = wakeLock
      if (lock == null) {
        val pm = appContext.getSystemService(Context.POWER_SERVICE) as PowerManager
        lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "shubhu:playback").apply {
          setReferenceCounted(false)
        }
        wakeLock = lock
      }
      lock.acquire(6 * 60 * 60 * 1000L)
    } catch (_: Throwable) {
      // Wake lock is best effort; ExoPlayer keeps its own wake mode too.
    }
  }

  private fun releaseWakeLock() {
    try {
      val lock = wakeLock
      if (lock != null && lock.isHeld) lock.release()
    } catch (_: Throwable) {
      // ignore
    }
  }

  @JavascriptInterface
  fun initialize(): String = onMain {
    Log.i(NATIVE_TAG, "initialize() called")
    requestNotificationPermission()
    NativeAudioRuntime.initialize(appContext)
    ok(stateJson())
  }

  @JavascriptInterface
  fun setSource(src: String?, title: String?, artist: String?, artworkUrl: String?): String = onMain {
    val clean = src?.trim().orEmpty()
    if (clean.isEmpty()) {
      return@onMain fail("src is required")
    }
    NativeAudioRuntime.setSource(appContext, clean, null, title, artist, artworkUrl)
    ok(stateJson())
  }

  @JavascriptInterface
  fun play(): String = onMain {
    Log.i(NATIVE_TAG, "play() called")
    requestNotificationPermission()
    NativeAudioRuntime.play(appContext)
    acquireWakeLock()
    ok(stateJson())
  }

  @JavascriptInterface
  fun pause(): String = onMain {
    NativeAudioRuntime.pause(appContext)
    releaseWakeLock()
    ok(stateJson())
  }

  @JavascriptInterface
  fun seekTo(position: Double): String = onMain {
    if (position.isFinite()) {
      NativeAudioRuntime.seekTo(appContext, position)
    }
    ok(stateJson())
  }

  @JavascriptInterface
  fun setRate(rate: Double): String = onMain {
    if (rate.isFinite() && rate > 0.0) {
      NativeAudioRuntime.setRate(appContext, rate)
    }
    ok(stateJson())
  }

  @JavascriptInterface
  fun getState(): String = onMain {
    val state = stateJson()
    // Release the wake lock when playback reached a terminal state so it does
    // not stay held after the queue ends.
    val status = state.optString("status")
    if (status == "ended" || status == "error" || status == "idle") releaseWakeLock()
    ok(state)
  }

  private fun hasMediaSession(): Boolean {
    // Use reflection because the app module does not compile against media3
    // classes directly; only the plugin module owns them.
    return try {
      NativeAudioRuntime::class.java.getMethod("mediaSession").invoke(NativeAudioRuntime) != null
    } catch (_: Throwable) {
      false
    }
  }

  @JavascriptInterface
  fun diagnostics(): String {
    return try {
      JSONObject()
        .put("ok", true)
        .put("version", 3)
        .put("sdk", Build.VERSION.SDK_INT)
        .put("notificationPermission", hasNotificationPermission())
        .put("hasSession", hasMediaSession())
        .put("wakeLockHeld", wakeLock?.isHeld == true)
        .toString()
    } catch (t: Throwable) {
      fail(t.message ?: "diagnostics failed")
    }
  }

  @JavascriptInterface
  fun openNotificationSettings(): String {
    return try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, activity.packageName)
      } else {
        android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
          .setData(android.net.Uri.parse("package:${activity.packageName}"))
      }
      intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      JSONObject().put("ok", true).toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Could not open notification settings")
    }
  }

  // ── Stream resolution (phone IP) ──────────────────────────────────────────

  @JavascriptInterface
  fun resolveStream(videoId: String?, quality: String?): String {
    val id = videoId?.trim().orEmpty()
    if (id.length != 11) {
      return fail("Invalid videoId")
    }
    return try {
      val t0 = System.currentTimeMillis()
      val pick = resolveAudio(id, quality ?: "medium")
      Log.i(
        NATIVE_TAG,
        "resolveStream ok video=$id quality=${quality ?: "medium"} itag=${pick.itag} mime=${pick.mimeType} ms=${System.currentTimeMillis() - t0} host=${runCatching { URL(pick.url).host }.getOrDefault("?")}",
      )
      JSONObject()
        .put("ok", true)
        .put("streamUrl", pick.url)
        .put("mimeType", pick.mimeType)
        .put("bitrate", pick.bitrate)
        .put("itag", pick.itag)
        .toString()
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "resolveStream failed video=$id: ${t.message ?: t.toString()}")
      fail(t.message ?: "YouTube did not provide a playable audio stream.")
    }
  }

  /**
   * On-device diagnostic used from chrome://inspect: resolves a video on the
   * phone network and fetches the first bytes of the chosen audio URL so the
   * real HTTP status is visible in logcat/console.
   */
  @JavascriptInterface
  fun selfTest(videoId: String?, quality: String?): String {
    val id = videoId?.trim().orEmpty()
    val out = JSONObject().put("bridge", true).put("sdk", Build.VERSION.SDK_INT)
    if (id.length != 11) return out.put("ok", false).put("error", "Invalid videoId").toString()
    val q = quality ?: "medium"
    val t0 = System.currentTimeMillis()
    try {
      val pick = resolveAudio(id, q)
      out.put("resolveMs", System.currentTimeMillis() - t0)
      out.put("itag", pick.itag)
      out.put("mimeType", pick.mimeType)
      out.put("bitrate", pick.bitrate)
      out.put("url", pick.url)
      var conn: HttpURLConnection? = null
      try {
        val c = URL(pick.url).openConnection() as HttpURLConnection
        conn = c
        c.connectTimeout = 15000
        c.readTimeout = 15000
        c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", "ExoPlayerLib/1.4.1 (Linux; Android 10)")
        c.setRequestProperty("Range", "bytes=0-4095")
        val code = c.responseCode
        out.put("fetchCode", code)
        out.put("finalHost", c.url.host)
        out.put("contentType", c.contentType ?: "")
        if (code in 200..299) {
          val buf = ByteArray(4096)
          val read = c.inputStream.use { it.read(buf) }
          out.put("readBytes", read)
        } else {
          val text = c.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty().take(300)
          out.put("errorBody", text)
        }
      } catch (t: Throwable) {
        out.put("fetchError", t.message ?: t.toString())
      } finally {
        runCatching { conn?.disconnect() }
      }
    } catch (t: Throwable) {
      out.put("resolveError", t.message ?: t.toString())
    }
    val text = out.put("ok", true).toString()
    Log.i(NATIVE_TAG, "selfTest $text")
    return text
  }

  private fun resolveAudio(videoId: String, quality: String): StreamPick {
    val androidUa = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip"
    val clients = listOf(
      Triple("3", "20.10.38", androidUa) to JSONObject().put(
        "client",
        JSONObject()
          .put("clientName", "ANDROID")
          .put("clientVersion", "20.10.38")
          .put("androidSdkVersion", 34)
          .put("osName", "Android")
          .put("osVersion", "14")
          .put("userAgent", androidUa)
          .put("hl", "en")
          .put("gl", "US"),
      ),
      Triple(
        "5",
        "20.10.4",
        "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)",
      ) to JSONObject().put(
        "client",
        JSONObject()
          .put("clientName", "IOS")
          .put("clientVersion", "20.10.4")
          .put("deviceMake", "Apple")
          .put("deviceModel", "iPhone16,2")
          .put("osName", "iPhone OS")
          .put("osVersion", "18.1.0.22B83")
          .put("hl", "en")
          .put("gl", "US"),
      ),
    )

    var lastReason = "YouTube did not provide a playable audio stream."
    for ((client, context) in clients) {
      var conn: HttpURLConnection? = null
      try {
        val requestBody = JSONObject()
          .put("context", context)
          .put("videoId", videoId)
          .put("contentCheckOk", true)
          .put("racyCheckOk", true)
          .toString()
        val connection = URL("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
          .openConnection() as HttpURLConnection
        conn = connection
        connection.requestMethod = "POST"
        connection.connectTimeout = 12000
        connection.readTimeout = 15000
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("Origin", "https://www.youtube.com")
        connection.setRequestProperty("User-Agent", client.third)
        connection.setRequestProperty("X-YouTube-Client-Name", client.first)
        connection.setRequestProperty("X-YouTube-Client-Version", client.second)
        connection.outputStream.use { it.write(requestBody.toByteArray(Charsets.UTF_8)) }

        val code = connection.responseCode
        val stream = if (code in 200..299) connection.inputStream else connection.errorStream
        val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
        if (code !in 200..299) {
          lastReason = "YouTube returned HTTP $code."
          continue
        }

        val data = JSONObject(text)
        val status = data.optJSONObject("playabilityStatus")
        val reason = status?.optString("reason").orEmpty()
        if (reason.isNotBlank()) lastReason = reason

        val streaming = data.optJSONObject("streamingData") ?: continue
        val formats = mutableListOf<JSONObject>()
        for (key in listOf("adaptiveFormats", "formats")) {
          val arr = streaming.optJSONArray(key) ?: continue
          for (i in 0 until arr.length()) {
            arr.optJSONObject(i)?.let { formats.add(it) }
          }
        }

        val audio = formats.mapNotNull { f ->
          val mime = f.optString("mimeType")
          val url = f.optString("url")
          if (!mime.startsWith("audio/") || url.isBlank()) return@mapNotNull null
          val bitrate = when {
            f.optDouble("bitrate", 0.0) > 0.0 -> f.optDouble("bitrate", 0.0)
            f.optDouble("audioBitrate", 0.0) > 0.0 -> f.optDouble("audioBitrate", 0.0) * 1000.0
            else -> 0.0
          }
          StreamPick(url, mime.substringBefore(";"), bitrate, f.optInt("itag", 0))
        }
        if (audio.isEmpty()) continue

        val pick = when (quality) {
          "low" -> audio.minByOrNull { it.bitrate } ?: audio.first()
          "high" -> audio.filter { it.mimeType.startsWith("audio/mp4") }
            .maxByOrNull { it.bitrate }
            ?: audio.maxByOrNull { it.bitrate }
            ?: audio.first()
          else -> {
            val band = audio.filter { it.bitrate in 96000.0..160000.0 }
            if (band.isNotEmpty()) {
              band.sortedBy { if (it.mimeType.startsWith("audio/mp4")) 0 else 1 }.first()
            } else {
              audio.minByOrNull { kotlin.math.abs(it.bitrate - 128000.0) } ?: audio.first()
            }
          }
        }
        return pick
      } catch (t: Throwable) {
        lastReason = t.message ?: "Could not resolve the audio stream."
      } finally {
        conn?.disconnect()
      }
    }
    throw Exception(lastReason)
  }

  // ── On-device downloads ───────────────────────────────────────────────────

  @JavascriptInterface
  fun startDownload(jobId: String?, videoId: String?, quality: String?): String {
    val id = jobId?.trim().orEmpty()
    val video = videoId?.trim().orEmpty()
    if (id.isEmpty() || id.length > 120) return fail("Invalid download job id")
    if (video.length != 11) return fail("Invalid videoId")
    val safeId = id.replace(Regex("[^A-Za-z0-9_.-]"), "_")
    val existing = downloads[safeId]
    if (existing != null && existing.status == "running") {
      return JSONObject().put("ok", true).put("status", "running").toString()
    }
    val state = DownloadState()
    downloads[safeId] = state
    val q = quality ?: "medium"
    downloadPool.execute { runDownload(safeId, video, q, state) }
    return JSONObject().put("ok", true).put("status", "running").toString()
  }

  @JavascriptInterface
  fun getDownloadState(jobId: String?): String {
    val id = jobId?.trim().orEmpty()
    val state = downloads[id] ?: return fail("Unknown download job")
    return JSONObject()
      .put("ok", true)
      .put("status", state.status)
      .put("loaded", state.loaded)
      .put("total", state.total)
      .put("mimeType", state.mimeType)
      .apply { if (!state.error.isNullOrBlank()) put("error", state.error) }
      .toString()
  }

  @JavascriptInterface
  fun readDownloadChunk(jobId: String?, offset: Double, length: Int): String {
    val id = jobId?.trim().orEmpty()
    val state = downloads[id] ?: return fail("Unknown download job")
    val file = state.file ?: return fail("Download file is not ready")
    if (!file.exists()) return fail("Download file is missing")
    val start = if (offset.isFinite() && offset > 0) offset.toLong() else 0L
    val max = if (length in 1..1048576) length else 524288
    return try {
      java.io.RandomAccessFile(file, "r").use { raf ->
        if (start >= raf.length()) {
          return JSONObject().put("ok", true).put("data", "").put("eof", true).toString()
        }
        raf.seek(start)
        val remaining = (raf.length() - start).coerceAtMost(max.toLong()).toInt()
        val buf = ByteArray(remaining)
        var read = 0
        while (read < remaining) {
          val n = raf.read(buf, read, remaining - read)
          if (n < 0) break
          read += n
        }
        val bytes = if (read == remaining) buf else buf.copyOf(read)
        val encoded = Base64.encodeToString(bytes, Base64.NO_WRAP)
        JSONObject()
          .put("ok", true)
          .put("data", encoded)
          .put("eof", start + read >= raf.length())
          .toString()
      }
    } catch (t: Throwable) {
      fail(t.message ?: "Could not read the download file")
    }
  }

  @JavascriptInterface
  fun finishDownload(jobId: String?): String {
    val id = jobId?.trim().orEmpty()
    val state = downloads.remove(id) ?: return JSONObject().put("ok", true).toString()
    state.cancelled = true
    if (state.status == "running" || state.status == "done") state.status = "done"
    runCatching { state.connection?.disconnect() }
    runCatching { state.file?.delete() }
    state.file = null
    return JSONObject().put("ok", true).toString()
  }

  @JavascriptInterface
  fun cancelDownload(jobId: String?): String {
    val id = jobId?.trim().orEmpty()
    val state = downloads[id] ?: return JSONObject().put("ok", true).toString()
    state.cancelled = true
    if (state.status == "running") state.status = "cancelled"
    runCatching { state.connection?.disconnect() }
    return JSONObject().put("ok", true).toString()
  }

  private fun runDownload(safeId: String, videoId: String, quality: String, state: DownloadState) {
    try {
      val pick = resolveAudio(videoId, quality)
      state.mimeType = pick.mimeType
      if (state.cancelled) {
        state.status = "cancelled"
        return
      }
      val dir = File(appContext.cacheDir, "shubhu-downloads").apply { mkdirs() }
      // Clean up old temp files from interrupted downloads.
      runCatching {
        val cutoff = System.currentTimeMillis() - 12 * 60 * 60 * 1000L
        dir.listFiles()?.forEach { f ->
          if (f.isFile && f.lastModified() < cutoff && f.name != "$safeId.bin") f.delete()
        }
      }
      val file = File(dir, "$safeId.bin")
      file.delete()
      state.file = file

      val connection = URL(pick.url).openConnection() as HttpURLConnection
      state.connection = connection
      connection.requestMethod = "GET"
      connection.connectTimeout = 15000
      connection.readTimeout = 20000
      connection.instanceFollowRedirects = true
      connection.setRequestProperty(
        "User-Agent",
        "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
      )
      connection.setRequestProperty("Range", "bytes=0-")

      try {
        val code = connection.responseCode
        if (code !in 200..299) {
          state.error = "The audio source refused the download (HTTP $code)."
          state.status = "error"
          return
        }
        val length = connection.contentLengthLong
        if (length > 0) state.total = length

        connection.inputStream.use { input ->
          file.outputStream().use { out ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              if (state.cancelled) {
                state.status = "cancelled"
                return
              }
              val read = input.read(buffer)
              if (read < 0) break
              if (read == 0) continue
              out.write(buffer, 0, read)
              state.loaded += read
            }
          }
        }

        if (state.cancelled) {
          state.status = "cancelled"
          return
        }
        if (state.loaded < 1024L) {
          state.error = "The audio source returned an empty file."
          state.status = "error"
          return
        }
        state.status = "done"
      } finally {
        runCatching { connection.disconnect() }
        state.connection = null
      }
    } catch (t: Throwable) {
      if (state.cancelled) {
        state.status = "cancelled"
      } else {
        state.error = t.message ?: "Download failed"
        state.status = "error"
      }
    }
  }
}
