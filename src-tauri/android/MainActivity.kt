package com.shubhu.music

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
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
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class MainActivity : TauriActivity() {
  private var shubhuWebView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    shubhuWebView = webView
    // Direct JS bridge for background audio. It bypasses Tauri IPC/ACL limits
    // and resolves YouTube stream URLs from the phone's own IP address.
    webView.addJavascriptInterface(ShubhuNativeBridge(this), "ShubhuNative")
  }

  override fun onPause() {
    super.onPause()
    // WryActivity pauses WebView timers when the activity pauses. The native
    // Media3 player keeps playing in the background, and the web layer must
    // keep running too so state polling, song-end auto-advance and the queue
    // stay alive while minimized or on the lock screen.
    shubhuWebView?.onResume()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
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
 */
class ShubhuNativeBridge(private val activity: Activity) {
  private val mainHandler = Handler(Looper.getMainLooper())

  private data class StreamPick(
    val url: String,
    val mimeType: String,
    val bitrate: Double,
    val itag: Int,
  )

  private fun ok(state: JSONObject): String =
    JSONObject().put("ok", true).put("state", state).toString()

  private fun fail(message: String): String =
    JSONObject().put("ok", false).put("error", message).toString()

  private fun stateJson(): JSONObject {
    val s = NativeAudioRuntime.getState(activity.applicationContext)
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

  @JavascriptInterface
  fun initialize(): String = onMain {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) !=
      PackageManager.PERMISSION_GRANTED
    ) {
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
    NativeAudioRuntime.initialize(activity.applicationContext)
    ok(stateJson())
  }

  @JavascriptInterface
  fun setSource(src: String?, title: String?, artist: String?, artworkUrl: String?): String = onMain {
    val clean = src?.trim().orEmpty()
    if (clean.isEmpty()) {
      return@onMain fail("src is required")
    }
    NativeAudioRuntime.setSource(activity.applicationContext, clean, null, title, artist, artworkUrl)
    ok(stateJson())
  }

  @JavascriptInterface
  fun play(): String = onMain {
    NativeAudioRuntime.play(activity.applicationContext)
    ok(stateJson())
  }

  @JavascriptInterface
  fun pause(): String = onMain {
    NativeAudioRuntime.pause(activity.applicationContext)
    ok(stateJson())
  }

  @JavascriptInterface
  fun seekTo(position: Double): String = onMain {
    if (position.isFinite()) {
      NativeAudioRuntime.seekTo(activity.applicationContext, position)
    }
    ok(stateJson())
  }

  @JavascriptInterface
  fun setRate(rate: Double): String = onMain {
    if (rate.isFinite() && rate > 0.0) {
      NativeAudioRuntime.setRate(activity.applicationContext, rate)
    }
    ok(stateJson())
  }

  @JavascriptInterface
  fun getState(): String = onMain { ok(stateJson()) }

  @JavascriptInterface
  fun resolveStream(videoId: String?, quality: String?): String {
    val id = videoId?.trim().orEmpty()
    if (id.length != 11) {
      return fail("Invalid videoId")
    }
    return lookupStream(id, quality ?: "medium")
  }

  private fun lookupStream(videoId: String, quality: String): String {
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
        return JSONObject()
          .put("ok", true)
          .put("streamUrl", pick.url)
          .put("mimeType", pick.mimeType)
          .put("bitrate", pick.bitrate)
          .put("itag", pick.itag)
          .toString()
      } catch (t: Throwable) {
        lastReason = t.message ?: "Could not resolve the audio stream."
      } finally {
        conn?.disconnect()
      }
    }
    return fail(lastReason)
  }
}
