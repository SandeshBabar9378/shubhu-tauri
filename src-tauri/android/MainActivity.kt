package com.shubhu.music

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.provider.MediaStore
import org.json.JSONArray
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.metrolist.innertubex.InnerTube
import com.metrolist.innertubex.extraction.AudioQuality
import com.metrolist.innertubex.extraction.ContentHints
import com.metrolist.innertubex.extraction.PlayableStream
import com.metrolist.innertubex.extraction.YouTubeStreams
import com.metrolist.innertubex.extraction.potoken.WebViewTokenProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val NATIVE_TAG = "ShubhuNative"
private const val CHANNEL_PLAYBACK = "shubhu_playback"
private const val NOTIF_PLAYBACK = 9501
private const val CHANNEL_DOWNLOADS = "shubhu_downloads"
private const val NOTIF_DOWNLOADS = 9502
private const val DOWNLOAD_NOTIF_PREFS = "shubhu_download_notification"
private const val KEY_DISMISSED_TERMINAL = "dismissed_terminal_signature"
private const val KEY_LAST_POSTED = "last_posted_signature"
private const val SHUBHU_VOICE_REQUEST = 7741

class MainActivity : TauriActivity() {
  private var shubhuWebView: WebView? = null
  // Launch intents can arrive before the WebView or React shell is ready.
  // Keep each action until the JavaScript bridge actually polls it.
  private val pendingDownloadActions = ConcurrentLinkedQueue<String>()
  private fun rememberDownloadAction(intent: Intent?) {
    val action = intent?.getStringExtra("shubhu_download_action") ?: return
    if (action == "open" || action == "pause" || action == "resume" || action == "cancel" || action == "retry") pendingDownloadActions.add(action)
    intent.removeExtra("shubhu_download_action")
  }
  fun takeDownloadAction(): String = pendingDownloadActions.poll() ?: ""

  override fun onNewIntent(intent: Intent) {
    rememberDownloadAction(intent)
    super.onNewIntent(intent)
    setIntent(intent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    outState.putStringArrayList("shubhu_pending_download_actions", ArrayList(pendingDownloadActions))
    super.onSaveInstanceState(outState)
  }
  // Registered before STARTED so the result is delivered even if Android
  // recreates the activity while its runtime permission dialog is showing.
  private val audioPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { granted ->
    ShubhuAudioAccess.onPermissionResult(this, granted)
  }

  // Only used on Android 8/9, where public Music writes need WRITE_EXTERNAL_STORAGE.
  private val downloadPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { granted ->
    ShubhuDownloadAccess.onPermissionResult(this, granted)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    shubhuWebView = webView
    ShubhuPlayer.attachWebView(webView)
    // Direct JS bridge for background audio. It bypasses Tauri IPC/ACL limits
    // and resolves YouTube stream URLs from the phone's own IP address.
    webView.addJavascriptInterface(ShubhuNativeBridge(this), "ShubhuNative")
    ShubhuPublicStorage.attachWebView(webView)
    ShubhuAudioAccess.attachWebView(webView)
    ShubhuDownloadAccess.attachWebView(webView)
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
    keepWebViewAlive()
  }

  override fun onResume() {
    super.onResume()
    keepWebViewAlive()
    // Recheck the real Android permission on every resume (for example after
    // granting/revoking it in Android Settings).
    Handler(Looper.getMainLooper()).post {
      if (!isFinishing && !isDestroyed) ShubhuAudioAccess.onResume(this)
      if (!isFinishing && !isDestroyed) ShubhuDownloadAccess.onResume(this)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    savedInstanceState?.getStringArrayList("shubhu_pending_download_actions")?.let { pendingDownloadActions.addAll(it) }
    rememberDownloadAction(intent)
    // Allow chrome://inspect over USB (adb) so the WebView state can be
    // inspected while debugging the app on a real device.
    WebView.setWebContentsDebuggingEnabled(true)
    ShubhuAudioAccess.registerLauncher(audioPermissionLauncher)
    ShubhuDownloadAccess.registerLauncher(downloadPermissionLauncher)
    YtResolver.init(applicationContext)
    Thread({ YtResolver.prewarm() }, "shubhu-yt-warm").start()

    // Shubhu is always dark: keep status/navigation icons light on a dark bar.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = shubhuWebView
        if (view == null) { moveTaskToBack(true); return }
        view.evaluateJavascript("(typeof window.__shubhuBack === 'function' && window.__shubhuBack())") { handled ->
          if (handled != "true" && !isFinishing && !isDestroyed) moveTaskToBack(true)
        }
      }
    })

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

    // Normal audio access uses Android's own runtime permission dialog:
    // READ_EXTERNAL_STORAGE on Android 10-12 and READ_MEDIA_AUDIO on Android
    // 13+. The SAF folder picker (ShubhuPublicStorage) is kept only as an
    // explicit optional fallback and is never launched automatically.
    Handler(Looper.getMainLooper()).postDelayed({
      if (!isFinishing && !isDestroyed) ShubhuAudioAccess.onLaunch(this)
    }, 1500L)
  }

  fun startVoiceInput(languageTag: String?) {
    Handler(Looper.getMainLooper()).post {
      try {
        val intent = Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
          putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
          putExtra(
            android.speech.RecognizerIntent.EXTRA_LANGUAGE,
            languageTag?.takeIf { it.isNotBlank() } ?: java.util.Locale.getDefault().toLanguageTag(),
          )
          putExtra(android.speech.RecognizerIntent.EXTRA_MAX_RESULTS, 1)
          putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "Speak a command for Shubhu")
        }
        startActivityForResult(intent, SHUBHU_VOICE_REQUEST)
      } catch (t: Throwable) {
        deliverVoiceResult("", "unavailable")
      }
    }
  }

  private fun deliverVoiceResult(text: String, error: String) {
    Handler(Looper.getMainLooper()).post {
      val payload = JSONObject()
        .put("ok", error.isEmpty())
        .put("text", text)
        .put("error", error)
        .toString()
      shubhuWebView?.evaluateJavascript(
        "(function(){var d=${JSONObject.quote(payload)};if(typeof window.__shubhuVoiceResult==='function'){try{window.__shubhuVoiceResult(d)}catch(e){}}})()",
        null,
      )
    }
  }

  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == SHUBHU_VOICE_REQUEST) {
      val text = if (resultCode == RESULT_OK) {
        data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)?.firstOrNull().orEmpty().trim()
      } else ""
      deliverVoiceResult(
        text,
        when {
          resultCode != RESULT_OK -> "cancelled"
          text.isEmpty() -> "no-speech"
          else -> ""
        },
      )
      return
    }
    ShubhuPublicStorage.handleActivityResult(this, requestCode, resultCode, data)
  }
}

// ── Native playback (ExoPlayer + MediaSession + foreground MediaSessionService) ──

data class NativePlayerState(
  val status: String,
  val currentTime: Double,
  val duration: Double,
  val isPlaying: Boolean,
  val buffering: Boolean,
  val rate: Double,
  val error: String? = null,
  val localTrackId: String? = null,
  val localQueue: Boolean = false,
  val localPreviousId: String? = null,
  val localNextId: String? = null,
  val localSleepEnded: Boolean = false,
  val localTransitionReason: Int? = null,
  val failedLocalIds: List<String> = emptyList(),
)

// ── YouTube stream resolver (OpenTune-style client walk) ─────────────────────

/**
 * Resolves a YouTube audio stream the way OpenTune v1.2.0's StreamResolver does:
 *
 *  1. Mint a visitor id (youtube.com/sw.js_data) and send it on every player
 *     request. Without one, YouTube hands out links that serve a few bytes and
 *     then answer 403 to real playback.
 *  2. Walk device clients (YouTube Music Android, TV, Quest VR, iOS, Android)
 *     instead of trusting one. The client that last worked is tried first.
 *  3. Only accept formats that carry a plain `url`, and probe the URL with the
 *     minting client's own User-Agent/Origin/Referer and a real range request
 *     before giving it to ExoPlayer.
 *  4. Remember which URL belongs to which client, so the media fetch (and a
 *     re-resolve after a refusal) repeats the same headers.
 */
object YtResolver {
  data class YtStream(
    val url: String,
    val mimeType: String,
    val bitrate: Double,
    val itag: Int,
    val headers: Map<String, String>,
    val clientName: String,
  )

  data class UrlInfo(val videoId: String, val quality: String, val headers: Map<String, String>)

  private data class YtClient(
    val name: String,
    val version: String,
    val clientId: String,
    val userAgent: String,
    val origin: String? = null,
    val osName: String? = null,
    val osVersion: String? = null,
    val deviceMake: String? = null,
    val deviceModel: String? = null,
    val androidSdk: Int? = null,
  ) {
    fun mediaHeaders(): Map<String, String> {
      val out = LinkedHashMap<String, String>()
      out["User-Agent"] = userAgent
      if (origin != null) {
        out["Origin"] = origin
        out["Referer"] = "$origin/"
      }
      return out
    }
  }

  private val ANDROID_MUSIC_UA =
    "com.google.android.apps.youtube.music/8.39.42 (Linux; U; Android 15; en_US; Pixel 9 Pro; Build/AP4A.250205.002) gzip"
  private val VR_UA =
    "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"

  private val CLIENTS = listOf(
    YtClient(
      name = "ANDROID_MUSIC", version = "8.39.42", clientId = "21", userAgent = ANDROID_MUSIC_UA,
      osName = "Android", osVersion = "15", deviceMake = "Google", deviceModel = "Pixel 9 Pro", androidSdk = 35,
    ),
    YtClient(
      name = "TVHTML5", version = "7.20260707.07.00", clientId = "7",
      userAgent = "Mozilla/5.0(SMART-TV; Linux; Tizen 4.0.0.2) AppleWebkit/605.1.15 (KHTML, like Gecko) SamsungBrowser/9.2 TV Safari/605.1.15",
      origin = "https://www.youtube.com",
    ),
    YtClient(
      name = "ANDROID_VR", version = "1.65.10", clientId = "28", userAgent = VR_UA,
      osName = "Android", osVersion = "12L", deviceMake = "Oculus", deviceModel = "Quest 3", androidSdk = 32,
    ),
    YtClient(
      name = "ANDROID_VR", version = "1.43.32", clientId = "28",
      userAgent = "com.google.android.apps.youtube.vr.oculus/1.43.32 (Linux; U; Android 12; en_US; Quest 3; Build/SQ3A.220605.009.A1; Cronet/107.0.5284.2)",
      osName = "Android", osVersion = "12", deviceMake = "Oculus", deviceModel = "Quest 3", androidSdk = 32,
    ),
    YtClient(
      name = "IOS", version = "21.26.4", clientId = "5",
      userAgent = "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
      osName = "iPhone", osVersion = "18.3.2.22D82", deviceMake = "Apple", deviceModel = "iPhone16,2",
    ),
    YtClient(
      name = "IOS", version = "21.29.1", clientId = "5",
      userAgent = "com.google.ios.youtube/21.29.1 (iPhone16,2; U; CPU iOS 18_5 like Mac OS X;)",
      osName = "iPhone", osVersion = "18.5.22F70", deviceMake = "Apple", deviceModel = "iPhone16,2",
    ),
    YtClient(
      name = "ANDROID", version = "21.26.364", clientId = "3",
      userAgent = "com.google.android.youtube/21.26.364 (Linux; U; Android 15; en_US; Pixel 9 Pro; Build/AP4A.250205.002; Cronet/132.0.6834.79) gzip",
      osName = "Android", osVersion = "15", deviceMake = "Google", deviceModel = "Pixel 9 Pro", androidSdk = 35,
    ),
  )

  private val WEB_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
  private val VISITOR_RE = Regex("Cg[A-Za-z0-9_%-]{40,}")

  const val CHUNK_BYTES = 512L * 1024L
  private const val PROBE_BYTES = CHUNK_BYTES
  private const val PROBE_MIN_READ = 16L * 1024L
  private const val CACHE_TTL_MS = 10 * 60 * 1000L

  private data class CacheEntry(val at: Long, val pick: YtStream)
  private val cache = ConcurrentHashMap<String, CacheEntry>()
  private val urlInfo = ConcurrentHashMap<String, UrlInfo>()
  @Volatile private var visitorData: String? = null
  @Volatile private var lastClientName: String? = null

  // InnerTubeX (the extraction library OpenTune uses) with a BotGuard PO token
  // minted in a WebView. YouTube caps token-less links after ~1 MB of audio;
  // a PO token removes that cap, so full songs stream and download.
  @Volatile private var appContextRef: Context? = null
  private var ktorClient: HttpClient? = null
  @Volatile private var ytStreams: YouTubeStreams? = null

  fun init(context: Context) {
    appContextRef = context.applicationContext
  }

  @Synchronized
  private fun ensureStreams(): YouTubeStreams? {
    ytStreams?.let { return it }
    val ctx = appContextRef ?: return null
    return try {
      val client = HttpClient(OkHttp)
      val inner = InnerTube(httpClient = client)
      val provider = WebViewTokenProvider(ctx.applicationContext)
      val ys = YouTubeStreams(innerTube = inner, tokenProvider = provider)
      ktorClient = client
      ytStreams = ys
      Log.i(NATIVE_TAG, "innertubex ready (BotGuard token provider attached)")
      ys
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "innertubex init failed: ${t.javaClass.simpleName}: ${t.message}")
      null
    }
  }

  /** Warms the visitor id, player script and BotGuard WebView before the first tap. */
  fun prewarm() {
    try {
      val ys = ensureStreams() ?: return
      runBlocking { ys.prewarm() }
      Log.i(NATIVE_TAG, "innertubex prewarm done")
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "innertubex prewarm failed: ${t.message}")
    }
  }

  private fun resolveWithInnerTube(videoId: String, quality: String): YtStream? {
    val ys = ensureStreams() ?: return null
    return try {
      val t0 = System.currentTimeMillis()
      val hints = ContentHints(wantVideo = false)
      val aq = when (quality) {
        "low" -> AudioQuality.LOW
        "high" -> AudioQuality.HIGH
        else -> AudioQuality.AUTO
      }
      val playable = runBlocking { ys.resolve(videoId, hints = hints, audioQuality = aq) }
      if (playable !is PlayableStream.Direct) {
        Log.w(NATIVE_TAG, "innertubex returned non-direct stream for $videoId (${playable.javaClass.simpleName})")
        return null
      }
      val s = playable.stream
      val stream = YtStream(
        url = s.audioUrl,
        mimeType = (s.mimeType ?: "audio/mp4").substringBefore(";"),
        bitrate = (s.bitrate ?: 0).toDouble(),
        itag = s.itag,
        headers = s.headers,
        clientName = "itx:${s.clientName}",
      )
      val probe = probeStream(stream)
      val past1m = probeAt(stream, 1_048_576L, 64L * 1024L)
      Log.i(
        NATIVE_TAG,
        "innertubex video=$videoId client=${s.clientName} itag=${s.itag} mime=${stream.mimeType} kbps=${(stream.bitrate / 1000).toInt()} probe=$probe past1m=$past1m ms=${System.currentTimeMillis() - t0}",
      )
      return if (probe == 200 || probe == 206) stream else null
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "innertubex failed video=$videoId: ${t.javaClass.simpleName}: ${t.message}")
      null
    }
  }

  private fun orderedClients(): List<YtClient> {
    val preferred = lastClientName ?: return CLIENTS
    return listOfNotNull(CLIENTS.firstOrNull { it.name == preferred }) +
      CLIENTS.filterNot { it.name == preferred }
  }

  /** Visitor id for the player request; cached for the process. */
  @Synchronized
  private fun ensureVisitorData(): String? {
    visitorData?.let { return it }
    var conn: HttpURLConnection? = null
    try {
      val c = URL("https://www.youtube.com/sw.js_data").openConnection() as HttpURLConnection
      conn = c
      c.connectTimeout = 8000
      c.readTimeout = 8000
      c.setRequestProperty("User-Agent", WEB_UA)
      if (c.responseCode !in 200..299) return null
      val text = c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
      val value = VISITOR_RE.find(text)?.value
      if (value != null) {
        visitorData = value
        Log.i(NATIVE_TAG, "yt visitor id ready (${value.length} chars)")
      }
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "yt visitor id failed: ${t.message}")
    } finally {
      runCatching { conn?.disconnect() }
    }
    return visitorData
  }

  private fun postPlayer(client: YtClient, videoId: String, visitor: String?): JSONObject {
    val clientObj = JSONObject()
      .put("clientName", client.name)
      .put("clientVersion", client.version)
      .put("hl", "en")
      .put("gl", "US")
    client.osName?.let { clientObj.put("osName", it) }
    client.osVersion?.let { clientObj.put("osVersion", it) }
    client.deviceMake?.let { clientObj.put("deviceMake", it) }
    client.deviceModel?.let { clientObj.put("deviceModel", it) }
    client.androidSdk?.let { clientObj.put("androidSdkVersion", it) }
    if (visitor != null) clientObj.put("visitorData", visitor)
    val body = JSONObject()
      .put("context", JSONObject().put("client", clientObj))
      .put("videoId", videoId)
      .put("contentCheckOk", true)
      .put("racyCheckOk", true)
      .toString()

    var conn: HttpURLConnection? = null
    try {
      val c = URL("https://www.youtube.com/youtubei/v1/player?prettyPrint=false").openConnection() as HttpURLConnection
      conn = c
      c.requestMethod = "POST"
      c.connectTimeout = 10000
      c.readTimeout = 12000
      c.doOutput = true
      c.setRequestProperty("Content-Type", "application/json")
      c.setRequestProperty("User-Agent", client.userAgent)
      c.setRequestProperty("X-YouTube-Client-Name", client.clientId)
      c.setRequestProperty("X-YouTube-Client-Version", client.version)
      if (client.origin != null) {
        c.setRequestProperty("Origin", client.origin)
        c.setRequestProperty("Referer", client.origin + "/")
      }
      if (visitor != null) c.setRequestProperty("X-Goog-Visitor-Id", visitor)
      c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      val code = c.responseCode
      val stream = if (code in 200..299) c.inputStream else c.errorStream
      val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
      if (code !in 200..299) throw IOException("player HTTP $code")
      return JSONObject(text)
    } finally {
      runCatching { conn?.disconnect() }
    }
  }

  private fun candidatesFor(data: JSONObject, quality: String, client: YtClient): List<YtStream> {
    val streaming = data.optJSONObject("streamingData") ?: return emptyList()
    val all = ArrayList<YtStream>()
    val seen = HashSet<String>()
    for (key in listOf("adaptiveFormats", "formats")) {
      val arr = streaming.optJSONArray(key) ?: continue
      for (i in 0 until arr.length()) {
        val f = arr.optJSONObject(i) ?: continue
        val mime = f.optString("mimeType")
        val url = f.optString("url")
        if (!mime.startsWith("audio/") || url.isBlank() || !seen.add(url)) continue
        val bitrate = when {
          f.optDouble("bitrate", 0.0) > 0.0 -> f.optDouble("bitrate", 0.0)
          f.optDouble("audioBitrate", 0.0) > 0.0 -> f.optDouble("audioBitrate", 0.0) * 1000.0
          else -> 0.0
        }
        all.add(
          YtStream(
            url = url,
            mimeType = mime.substringBefore(";"),
            bitrate = bitrate,
            itag = f.optInt("itag", 0),
            headers = client.mediaHeaders(),
            clientName = client.name,
          )
        )
      }
    }
    if (all.isEmpty()) return emptyList()
    val isMp4 = { s: YtStream -> s.mimeType.startsWith("audio/mp4") }
    return when (quality) {
      "low" -> all.sortedBy { it.bitrate }
      "high" -> all.sortedWith(compareByDescending<YtStream> { isMp4(it) }.thenByDescending { it.bitrate })
      else -> all.sortedWith(
        compareByDescending<YtStream> { it.bitrate in 96_000.0..160_000.0 }
          .thenByDescending { isMp4(it) }
          .thenBy { kotlin.math.abs(it.bitrate - 128_000.0) }
      )
    }
  }

  /** HTTP status of a real range read of [length] bytes at [offset] (or -1 on error). */
  fun probeAt(pick: YtStream, offset: Long, length: Long, needBytes: Long = 0L): Int {
    var conn: HttpURLConnection? = null
    return try {
      val c = URL(pick.url).openConnection() as HttpURLConnection
      conn = c
      c.connectTimeout = 8000
      c.readTimeout = 10000
      c.instanceFollowRedirects = true
      for ((k, v) in pick.headers) c.setRequestProperty(k, v)
      c.setRequestProperty("Range", "bytes=$offset-${offset + length - 1}")
      val code = c.responseCode
      if (code !in 200..299) return code
      if (needBytes > 0L) {
        var read = 0L
        val buf = ByteArray(16 * 1024)
        c.inputStream.use { input ->
          while (read < needBytes) {
            val n = input.read(buf)
            if (n < 0) break
            read += n
          }
        }
        if (read < needBytes) return -2
      }
      code
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "probe error: ${t.message}")
      -1
    } finally {
      runCatching { conn?.disconnect() }
    }
  }

  private fun probeStream(pick: YtStream): Int {
    var conn: HttpURLConnection? = null
    return try {
      val c = URL(pick.url).openConnection() as HttpURLConnection
      conn = c
      c.connectTimeout = 8000
      c.readTimeout = 10000
      c.instanceFollowRedirects = true
      for ((k, v) in pick.headers) c.setRequestProperty(k, v)
      c.setRequestProperty("Range", "bytes=0-${PROBE_BYTES - 1}")
      val code = c.responseCode
      if (code !in 200..299) return code
      val type = c.contentType.orEmpty()
      if (type.isNotBlank() && !type.startsWith("audio/") && !type.startsWith("application/octet-stream")) {
        return -3
      }
      var read = 0L
      val buf = ByteArray(16 * 1024)
      c.inputStream.use { input ->
        while (read < PROBE_MIN_READ) {
          val n = input.read(buf)
          if (n < 0) break
          read += n
        }
      }
      if (read < PROBE_MIN_READ) return -2
      code
    } catch (t: Throwable) {
      -1
    } finally {
      runCatching { conn?.disconnect() }
    }
  }

  fun resolve(videoId: String, quality: String, fresh: Boolean = false): YtStream {
    val key = "$videoId|$quality"
    if (!fresh) {
      cache[key]?.takeIf { System.currentTimeMillis() - it.at < CACHE_TTL_MS }?.let { return it.pick }
    }
    // 1) OpenTune's architecture: PO-token stream from the InnerTubeX library.
    resolveWithInnerTube(videoId, quality)?.let { pick ->
      cache[key] = CacheEntry(System.currentTimeMillis(), pick)
      urlInfo[pick.url] = UrlInfo(videoId, quality, pick.headers)
      if (urlInfo.size > 64) urlInfo.clear()
      return pick
    }

    // 2) Fallback: plain client walk (works where YouTube does not cap links).
    val visitor = ensureVisitorData()
    var lastReason = "YouTube did not provide a playable audio stream."
    for (client in orderedClients()) {
      try {
        val t0 = System.currentTimeMillis()
        val data = postPlayer(client, videoId, visitor)
        val statusObj = data.optJSONObject("playabilityStatus")
        val status = statusObj?.optString("status").orEmpty()
        val reason = statusObj?.optString("reason").orEmpty()
        if (status.isNotBlank() && status != "OK") {
          lastReason = reason.ifBlank { status }
          Log.w(NATIVE_TAG, "yt ${client.name} ${client.version}: $status ${reason.take(70)} video=$videoId")
          continue
        }
        val candidates = candidatesFor(data, quality, client)
        if (candidates.isEmpty()) {
          lastReason = "No direct audio format was offered."
          Log.w(NATIVE_TAG, "yt ${client.name}: no plain audio url video=$videoId")
          continue
        }
        for (pick in candidates.take(4)) {
          val code = probeStream(pick)
          if (code == 200 || code == 206) {
            cache[key] = CacheEntry(System.currentTimeMillis(), pick)
            urlInfo[pick.url] = UrlInfo(videoId, quality, pick.headers)
            if (urlInfo.size > 64) urlInfo.clear()
            lastClientName = client.name
            Log.i(
              NATIVE_TAG,
              "yt resolved video=$videoId client=${client.name} itag=${pick.itag} mime=${pick.mimeType} kbps=${(pick.bitrate / 1000).toInt()} probe=$code ms=${System.currentTimeMillis() - t0}",
            )
            return pick
          }
          Log.w(NATIVE_TAG, "yt probe failed client=${client.name} itag=${pick.itag} code=$code video=$videoId")
        }
        lastReason = "The audio link was refused by YouTube."
      } catch (t: Throwable) {
        lastReason = t.message ?: "Could not resolve the audio stream."
        Log.w(NATIVE_TAG, "yt client ${client.name} failed: ${t.message}")
      }
    }
    throw IOException(lastReason)
  }

  fun infoForUrl(url: String): UrlInfo? = urlInfo[url]

  fun headersForUrl(url: String): Map<String, String> {
    urlInfo[url]?.let { return it.headers }
    return clientForUrl(url)?.mediaHeaders() ?: emptyMap()
  }

  private fun clientForUrl(url: String): YtClient? {
    val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
    val name = uri.getQueryParameter("c")?.uppercase() ?: return null
    val version = uri.getQueryParameter("cver")
    return when {
      name == "ANDROID_MUSIC" -> CLIENTS.firstOrNull { it.name == "ANDROID_MUSIC" }
      name == "ANDROID_VR" -> CLIENTS.firstOrNull { it.name == "ANDROID_VR" && it.version == version }
        ?: CLIENTS.firstOrNull { it.name == "ANDROID_VR" }
      name.startsWith("IOS") -> CLIENTS.firstOrNull { it.name == "IOS" && it.version == version }
        ?: CLIENTS.firstOrNull { it.name == "IOS" }
      name.startsWith("ANDROID") -> CLIENTS.firstOrNull { it.name == "ANDROID" }
      name.startsWith("TVHTML5") -> CLIENTS.firstOrNull { it.name == "TVHTML5" }
      else -> null
    }
  }

  /** Total file size from a "bytes a-b/total" Content-Range header. */
  fun totalFromContentRange(value: String?): Long {
    if (value == null) return -1L
    return value.substringAfterLast('/', "").trim().toLongOrNull() ?: -1L
  }
}

/**
 * Media source data source for Shubhu. Local files and direct URLs are read
 * straight through; googlevideo is read as explicit 512 KB range pieces, with
 * the headers of the client that minted the URL. A refused piece triggers one
 * fresh resolve for the same video and continues at the same byte offset.
 */
internal class ShubhuDataSource(private val ctx: Context) : BaseDataSource(/* isNetwork = */ true) {
  private var spec: DataSpec? = null
  private var url: String = ""
  private var headers: Map<String, String> = emptyMap()
  private var videoId: String? = null
  private var quality: String = "medium"
  private var upstream: DataSource? = null
  private var nextPos = 0L
  private var endPos = 0L
  private var pieceLeft = 0L
  private var knownLength = -1L
  private var straight = false
  private var renewCount = 0
  private var started = false

  override fun open(dataSpec: DataSpec): Long {
    close()
    transferInitializing(dataSpec)
    spec = dataSpec
    url = dataSpec.uri.toString()
    headers = emptyMap()
    videoId = null
    renewCount = 0
    straight = false
    knownLength = -1L
    val scheme = dataSpec.uri.scheme?.lowercase() ?: ""
    if (scheme == "file" || scheme == "content" || scheme == "asset" || scheme == "android.resource") {
      val http = DefaultHttpDataSource.Factory().createDataSource()
      val local = DefaultDataSource(ctx, http)
      val length = local.open(dataSpec)
      upstream = local
      straight = true
      pieceLeft = Long.MAX_VALUE
      started = true
      transferStarted(dataSpec)
      return length
    }

    val info = YtResolver.infoForUrl(url)
    videoId = info?.videoId
    quality = info?.quality ?: "medium"
    headers = info?.headers ?: YtResolver.headersForUrl(url)
    nextPos = dataSpec.position
    endPos = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.position + dataSpec.length else Long.MAX_VALUE
    openPiece(nextPos)
    started = true
    transferStarted(dataSpec)
    return if (straight) {
      if (knownLength >= 0L) knownLength else C.LENGTH_UNSET.toLong()
    } else {
      if (knownLength > 0L) (endPos - dataSpec.position).coerceAtLeast(0L) else C.LENGTH_UNSET.toLong()
    }
  }

  private fun headerValue(map: Map<String, List<String>>, name: String): String? =
    map.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value?.firstOrNull()

  private fun openPiece(offset: Long) {
    val base = spec ?: throw IOException("No data spec")
    val want = minOf(YtResolver.CHUNK_BYTES, (endPos - offset).coerceAtLeast(1L))
    while (true) {
      val currentUrl = url
      val currentHeaders = headers
      val factory = DefaultHttpDataSource.Factory()
        .setConnectTimeoutMs(15000)
        .setReadTimeoutMs(25000)
        .setAllowCrossProtocolRedirects(true)
      if (!currentHeaders.containsKey("User-Agent")) factory.setUserAgent("Shubhu/1.0 (Android)")
      val http = factory.createDataSource()
      for ((k, v) in currentHeaders) http.setRequestProperty(k, v)
      val pieceSpec = base.withUri(Uri.parse(currentUrl)).subrange(offset - base.position, want)
      try {
        val got = http.open(pieceSpec)
        runCatching { upstream?.close() }
        upstream = http
        val contentRange = headerValue(http.responseHeaders, "Content-Range")
        if (contentRange == null) {
          // Server ignored Range and sent the whole body from byte 0.
          straight = true
          pieceLeft = if (got >= 0L) got else Long.MAX_VALUE
          if (offset > 0L) skipBytes(http, offset)
          if (knownLength < 0L && got >= 0L) knownLength = got
        } else {
          straight = false
          val total = YtResolver.totalFromContentRange(contentRange)
          if (total > 0L) {
            knownLength = total
            endPos = minOf(endPos, total)
          }
          pieceLeft = minOf(want, if (got >= 0L) got else want)
        }
        return
      } catch (e: HttpDataSource.InvalidResponseCodeException) {
        runCatching { http.close() }
        val code = e.responseCode
        Log.w(NATIVE_TAG, "source HTTP $code offset=$offset host=${runCatching { URL(currentUrl).host }.getOrDefault("?")}")
        val vid = videoId
        if ((code == 403 || code == 404 || code == 410) && vid != null && renewCount < 2) {
          renewCount++
          try {
            val fresh = YtResolver.resolve(vid, quality, fresh = true)
            url = fresh.url
            headers = fresh.headers
            Log.i(NATIVE_TAG, "stream renewed after HTTP $code video=$vid (${fresh.clientName})")
            continue
          } catch (t: Throwable) {
            Log.w(NATIVE_TAG, "stream renew failed video=$vid: ${t.message}")
            throw IOException("Audio stream refused (HTTP $code): ${t.message}", e)
          }
        }
        throw e
      } catch (t: Throwable) {
        runCatching { http.close() }
        throw t
      }
    }
  }

  private fun skipBytes(source: DataSource, count: Long) {
    var left = count
    val buf = ByteArray(32 * 1024)
    while (left > 0L) {
      val n = source.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
      if (n < 0) throw IOException("Stream ended while skipping to the requested position")
      left -= n
    }
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    if (length == 0) return 0
    if (!started) return C.RESULT_END_OF_INPUT
    val current = upstream ?: return C.RESULT_END_OF_INPUT
    if (straight) {
      val n = current.read(buffer, offset, length)
      if (n > 0) bytesTransferred(n)
      return n
    }
    if (nextPos >= endPos) return C.RESULT_END_OF_INPUT
    if (pieceLeft <= 0L) openPiece(nextPos)
    val up = upstream ?: return C.RESULT_END_OF_INPUT
    val want = minOf(length.toLong(), pieceLeft, endPos - nextPos).toInt().coerceAtLeast(1)
    var n = up.read(buffer, offset, want)
    if (n == C.RESULT_END_OF_INPUT) {
      if (nextPos >= endPos) return C.RESULT_END_OF_INPUT
      openPiece(nextPos)
      val nextUp = upstream ?: return C.RESULT_END_OF_INPUT
      n = nextUp.read(buffer, offset, want)
      if (n == C.RESULT_END_OF_INPUT) return n
    }
    if (n > 0) {
      nextPos += n
      pieceLeft -= n
      bytesTransferred(n)
    }
    return n
  }

  override fun getUri(): Uri? = runCatching { Uri.parse(url) }.getOrNull()

  override fun close() {
    val up = upstream
    upstream = null
    if (up != null) {
      runCatching { up.close() }
    }
    if (started) {
      started = false
      transferEnded()
    }
    spec = null
    pieceLeft = 0L
    straight = false
  }
}

internal class ShubhuDataSourceFactory(private val ctx: Context) : DataSource.Factory {
  override fun createDataSource(): DataSource = ShubhuDataSource(ctx)
}

/**
 * Process-wide ExoPlayer + MediaSession. The MediaSession belongs to
 * [ShubhuPlaybackService], which turns it into a foreground media service with
 * a media-style notification (title, artist, artwork, play/pause, next/prev).
 */
object ShubhuPlayer {
  private val main = Handler(Looper.getMainLooper())
  private var exo: ExoPlayer? = null
  private var forward: Player? = null
  private var session: MediaSession? = null
  private var appCtx: Context? = null
  private var lastError: String? = null
  private var wakeLock: PowerManager.WakeLock? = null
  @Volatile private var webViewRef: java.lang.ref.WeakReference<WebView>? = null

  fun attachWebView(webView: WebView) {
    webViewRef = java.lang.ref.WeakReference(webView)
  }

  /** Sends a notification/headset next-prev command into the React app. */
  private fun notifyJs(action: String) {
    val wv = webViewRef?.get() ?: return
    main.post {
      runCatching {
        wv.evaluateJavascript(
          "window.__shubhuMediaAction && window.__shubhuMediaAction('$action')",
          null,
        )
      }
    }
  }

  private fun acquireWakeLock(ctx: Context) {
    try {
      var lock = wakeLock
      if (lock == null) {
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
        lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "shubhu:playback").apply {
          setReferenceCounted(false)
        }
        wakeLock = lock
      }
      lock.acquire(6 * 60 * 60 * 1000L)
    } catch (_: Throwable) {
      // Best effort; ExoPlayer also holds its own wake mode while playing.
    }
  }

  private fun releaseWakeLock() {
    try {
      wakeLock?.takeIf { it.isHeld }?.release()
    } catch (_: Throwable) {
      // ignore
    }
  }

  fun ensure(context: Context) {
    if (exo != null && session != null) return
    val ctx = context.applicationContext
    appCtx = ctx

    // Reads googlevideo in explicit range pieces, with the headers of the
    // client that minted the URL, and re-resolves once when a URL is refused
    // (the same shape as OpenTune's SongSources/RenewingDataSource chain).
    val mediaSourceFactory = DefaultMediaSourceFactory(ctx)
      .setDataSourceFactory(ShubhuDataSourceFactory(ctx))
    val loadControl = DefaultLoadControl.Builder()
      .setBufferDurationsMs(15_000, 60_000, 1_000, 2_000)
      .setPrioritizeTimeOverSizeThresholds(true)
      .build()

    val p = ExoPlayer.Builder(ctx)
      .setMediaSourceFactory(mediaSourceFactory)
      .setLoadControl(loadControl)
      .build()
    val attrs = AudioAttributes.Builder()
      .setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
      .build()
    // true = let ExoPlayer handle audio focus (pause on calls, duck for alerts).
    p.setAudioAttributes(attrs, true)
    p.setHandleAudioBecomingNoisy(true)
    p.setWakeMode(C.WAKE_MODE_LOCAL)

    val wrapped = object : ForwardingPlayer(p) {
      // Notification creation reads the session player directly. Its current
      // queue item can change before the controller's metadata snapshot does.
      override fun getMediaMetadata(): MediaMetadata =
        p.currentMediaItem?.mediaMetadata?.takeIf { !it.title.isNullOrBlank() }
          ?: super.getMediaMetadata()


      override fun getAvailableCommands(): Player.Commands =
        super.getAvailableCommands().buildUpon()
          .add(Player.COMMAND_SEEK_TO_NEXT)
          .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
          .add(Player.COMMAND_SEEK_TO_PREVIOUS)
          .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
          .build()

      override fun isCommandAvailable(command: Int): Boolean {
        if (command == Player.COMMAND_SEEK_TO_NEXT || command == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) return true
        if (command == Player.COMMAND_SEEK_TO_PREVIOUS || command == Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) return true
        return super.isCommandAvailable(command)
      }

      override fun seekToNext() { if (localQueue) stepLocalQueue(true) else notifyJs("next") }
      override fun seekToNextMediaItem() { if (localQueue) stepLocalQueue(true) else notifyJs("next") }
      override fun seekToPrevious() { if (localQueue) stepLocalQueue(false) else notifyJs("previous") }
      override fun seekToPreviousMediaItem() { if (localQueue) stepLocalQueue(false) else notifyJs("previous") }
    }

    p.addListener(object : Player.Listener {
      override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        localTransitionReason = if (localQueue) reason else null
      }

      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (localQueue && !playWhenReady && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) {
          localSleepEnded = true
          releaseWakeLock()
        }
      }

      override fun onPlayerError(error: PlaybackException) {
        lastError = error.message ?: "Playback error"
        Log.e(NATIVE_TAG, "playerError ${error.errorCodeName}: ${error.message}", error)
        releaseWakeLock()
        if (localQueue) {
          val failedItem = p.currentMediaItem
          failedItem?.takeIf { it.localConfiguration?.uri?.path?.endsWith(".audio") == true }?.let {
            failedLocalIds.add(it.mediaId)
          }
          main.post {
            if (!localQueue || p.currentMediaItem !== failedItem || p.playerError !== error) return@post
            val index = p.currentMediaItemIndex
            if (p.mediaItemCount > 1 && (p.hasNextMediaItem() || p.repeatMode == Player.REPEAT_MODE_ALL)) {
              p.removeMediaItem(index)
              lastError = null
              p.prepare()
              appCtx?.let { play(it) }
            }
          }
        }
      }

      override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_READY) lastError = null
      }
    })

    val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
    val contentIntent = launchIntent?.let {
      PendingIntent.getActivity(
        ctx,
        0,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
    val builder = MediaSession.Builder(ctx, wrapped)
    if (contentIntent != null) builder.setSessionActivity(contentIntent)

    exo = p
    forward = wrapped
    session = builder.build()
    Log.i(NATIVE_TAG, "player ready")
  }

  fun sessionOrNull(): MediaSession? = session
  fun playerOrNull(): Player? = exo
  fun hasSession(): Boolean = session != null
  fun isWakeLockHeld(): Boolean = wakeLock?.isHeld == true

  fun currentState(): NativePlayerState {
    val p = exo ?: return NativePlayerState("idle", 0.0, 0.0, false, false, 1.0, null)
    val rawDuration = p.duration
    val durationMs = if (rawDuration > 0) rawDuration else 0L
    val positionMs = maxOf(0L, p.currentPosition)
    val buffering = p.playbackState == Player.STATE_BUFFERING
    val isPlaying = p.isPlaying && lastError == null
    val status = when {
      lastError != null -> "error"
      p.playbackState == Player.STATE_ENDED -> "ended"
      buffering -> "loading"
      isPlaying -> "playing"
      else -> "idle"
    }
    return NativePlayerState(
      status = status,
      currentTime = positionMs / 1000.0,
      duration = durationMs / 1000.0,
      isPlaying = isPlaying,
      buffering = buffering,
      rate = p.playbackParameters.speed.toDouble(),
      error = lastError,
      localTrackId = p.currentMediaItem?.mediaId?.takeIf { localQueue },
      localQueue = localQueue,
      localPreviousId = localNeighbour(p, false)?.let { p.getMediaItemAt(it).mediaId },
      localNextId = localNeighbour(p, true)?.let { p.getMediaItemAt(it).mediaId },
      localSleepEnded = localSleepEnded,
      localTransitionReason = localTransitionReason,
      failedLocalIds = failedLocalIds.toList(),
    )
  }

  private var localQueue = false
  private var localSleepEnded = false
  private var localTransitionReason: Int? = null
  private val failedLocalIds = linkedSetOf<String>()

  private fun mediaItem(src: String, title: String?, artist: String?, artworkUrl: String?, id: String = "", album: String? = null): MediaItem {
    val metadata = MediaMetadata.Builder().apply {
      if (!title.isNullOrBlank()) setTitle(title)
      if (!artist.isNullOrBlank()) setArtist(artist)
      if (!album.isNullOrBlank()) setAlbumTitle(album)
      if (!artworkUrl.isNullOrBlank()) {
        runCatching { Uri.parse(artworkUrl) }.onSuccess { setArtworkUri(it) }
      }
    }.build()
    return MediaItem.Builder().setUri(src).setMediaId(id).setMediaMetadata(metadata).build()
  }

  fun setSource(ctx: Context, src: String, title: String?, artist: String?, artworkUrl: String?, id: String = "", album: String? = null) {
    ensure(ctx)
    val p = exo ?: return
    localQueue = false
    localSleepEnded = false
    localTransitionReason = null
    failedLocalIds.clear()
    p.repeatMode = Player.REPEAT_MODE_OFF
    p.shuffleModeEnabled = false
    p.setPauseAtEndOfMediaItems(false)
    lastError = null
    p.setMediaItem(mediaItem(src, title, artist, artworkUrl, id, album))
    p.prepare()
  }

  fun setLocalQueue(ctx: Context, payload: org.json.JSONArray, selected: String, position: Double, shuffle: Boolean, repeat: String, sleep: Boolean) {
    ensure(ctx)
    val p = exo ?: return
    val items = (0 until payload.length()).map { i ->
      val row = payload.getJSONObject(i)
      val uri = Uri.parse(row.getString("uri"))
      require(uri.scheme == "file" || uri.scheme == "content") { "Offline queue entries must be local." }
      mediaItem(uri.toString(), row.optString("title"), row.optString("artist"), row.optString("artworkUrl"), row.getString("id"), row.optString("album"))
    }
    val index = items.indexOfFirst { it.mediaId == selected }
    require(index >= 0) { "The selected local file is unavailable." }
    localQueue = true
    localSleepEnded = false
    localTransitionReason = null
    failedLocalIds.clear()
    lastError = null
    p.setMediaItems(items, index, (position.coerceAtLeast(0.0) * 1000).toLong())
    setLocalOptions(shuffle, repeat, sleep)
    p.prepare()
  }

  fun setLocalOptions(shuffle: Boolean, repeat: String, sleep: Boolean) {
    if (!localQueue) return
    val p = exo ?: return
    p.repeatMode = when {
      sleep -> Player.REPEAT_MODE_OFF
      repeat == "one" -> Player.REPEAT_MODE_ONE
      repeat == "all" -> Player.REPEAT_MODE_ALL
      else -> Player.REPEAT_MODE_OFF
    }
    p.shuffleModeEnabled = shuffle
    p.setPauseAtEndOfMediaItems(sleep)
    if (!sleep) localSleepEnded = false
  }

  // Use the current Media3 timeline and shuffle order, just as a manual skip
  // does. Repeat-one applies to automatic transitions, not a swipe.
  private fun localNeighbour(p: ExoPlayer, next: Boolean): Int? {
    if (!localQueue || p.mediaItemCount < 2) return null
    val current = p.currentMediaItemIndex
    if (current !in 0 until p.mediaItemCount) return null
    val repeat = if (p.repeatMode == Player.REPEAT_MODE_ONE) Player.REPEAT_MODE_OFF else p.repeatMode
    val timeline = p.currentTimeline
    val neighbour = if (next) timeline.getNextWindowIndex(current, repeat, p.shuffleModeEnabled)
      else timeline.getPreviousWindowIndex(current, repeat, p.shuffleModeEnabled)
    return neighbour.takeIf {
      it in 0 until p.mediaItemCount && it != current && p.getMediaItemAt(it).mediaId !in failedLocalIds
    }
  }

  fun swipeLocalQueue(next: Boolean, fromId: String, targetId: String) {
    val p = exo ?: return
    if (p.currentMediaItem?.mediaId != fromId) return
    val neighbour = localNeighbour(p, next) ?: return
    if (p.getMediaItemAt(neighbour).mediaId == targetId) p.seekToDefaultPosition(neighbour)
  }

  fun stepLocalQueue(next: Boolean) {
    if (!localQueue) return
    val p = exo ?: return
    val repeat = p.repeatMode
    if (repeat == Player.REPEAT_MODE_ONE) p.repeatMode = Player.REPEAT_MODE_OFF
    if (next) p.seekToNextMediaItem() else p.seekToPrevious()
    p.repeatMode = repeat
  }

  fun orderLocalQueue(order: org.json.JSONArray) {
    if (!localQueue) return
    val p = exo ?: return
    var destination = 0
    for (requested in 0 until order.length()) {
      val id = order.getString(requested)
      val from = (destination until p.mediaItemCount).firstOrNull { p.getMediaItemAt(it).mediaId == id } ?: continue
      if (from != destination) p.moveMediaItem(from, destination)
      destination++
    }
  }

  fun play(ctx: Context) {
    ensure(ctx)
    val p = exo ?: return
    if (p.mediaItemCount == 0) return
    localSleepEnded = false
    if (p.playbackState == Player.STATE_IDLE) {
      p.prepare()
    } else if (p.playbackState == Player.STATE_ENDED) {
      p.seekTo(0L)
    }
    lastError = null
    p.playWhenReady = true
    p.play()
    acquireWakeLock(ctx)
    startPlaybackService(ctx)
  }

  fun pause() {
    exo?.pause()
    releaseWakeLock()
  }

  fun seekTo(positionSec: Double) {
    if (!positionSec.isFinite()) return
    exo?.seekTo(maxOf(0L, (positionSec * 1000.0).toLong()))
  }

  fun setRate(rate: Double) {
    if (!rate.isFinite() || rate <= 0.0) return
    exo?.setPlaybackSpeed(rate.toFloat())
  }

  private fun startPlaybackService(ctx: Context) {
    runCatching {
      ctx.applicationContext.startService(
        Intent(ctx.applicationContext, ShubhuPlaybackService::class.java)
      )
    }.onFailure { Log.w(NATIVE_TAG, "playback startService failed", it) }
  }
}

class ShubhuPlaybackService : MediaSessionService() {
  private var observedPlayer: Player? = null
  private val nativeTransitions = object : Player.Listener {
    override fun onEvents(player: Player, events: Player.Events) {
      // Media3 1.4.1's notification listener refreshes on metadata, state and
      // timeline changes. A transition alone does not request an update.
      if (!events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) || events.containsAny(
        Player.EVENT_MEDIA_METADATA_CHANGED, Player.EVENT_PLAYBACK_STATE_CHANGED,
        Player.EVENT_PLAY_WHEN_READY_CHANGED, Player.EVENT_TIMELINE_CHANGED,
      )) return
      val session = ShubhuPlayer.sessionOrNull() ?: return
      if (!isSessionAdded(session)) return
      val foreground = player.playWhenReady &&
        (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING)
      onUpdateNotification(session, foreground)
    }
  }

  override fun onCreate() {
    super.onCreate()
    val provider = DefaultMediaNotificationProvider.Builder(applicationContext)
      .setChannelId(CHANNEL_PLAYBACK)
      .setNotificationId(NOTIF_PLAYBACK)
      .build()
      .apply { setSmallIcon(android.R.drawable.ic_media_play) }
    setMediaNotificationProvider(provider)

    ShubhuPlayer.ensure(applicationContext)
    ShubhuPlayer.sessionOrNull()?.let { session ->
      if (!isSessionAdded(session)) addSession(session)
    }
    observedPlayer = ShubhuPlayer.playerOrNull()?.also { it.addListener(nativeTransitions) }
    Log.i(NATIVE_TAG, "playback service created")
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
    ShubhuPlayer.ensure(applicationContext)
    return ShubhuPlayer.sessionOrNull()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    val player = ShubhuPlayer.playerOrNull()
    if (player == null || !player.playWhenReady) {
      stopSelf()
      return
    }
    // Keep playing when the task is swiped away while music is active.
  }

  override fun onDestroy() {
    observedPlayer?.removeListener(nativeTransitions)
    observedPlayer = null
    Log.i(NATIVE_TAG, "playback service destroyed")
    super.onDestroy()
  }
}

// ── Download notifications ───────────────────────────────────────────────────

private data class DownloadNote(
  val title: String,
  val loaded: Long,
  val total: Long,
  val status: String,
  val error: String?,
  val id: String = "",
)

private data class BuiltDownloadNotification(
  val notification: Notification,
  val signature: String,
  val terminal: Boolean,
  val hasRunning: Boolean,
)

/** Remembers dismissed terminal notifications so they are never auto-recreated. */
class DownloadNotificationDismissReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context?, intent: Intent?) {
    if (context == null) return
    val signature = intent?.getStringExtra("signature") ?: return
    context.applicationContext
      .getSharedPreferences(DOWNLOAD_NOTIF_PREFS, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_DISMISSED_TERMINAL, signature)
      .apply()
    // Dismissal is notification-only: queue records, history and audio stay.
  }
}

/**
 * Aggregated, swipe-dismissible download notification driven by the real JS
 * download queue. Active transfers show a determinate whole-batch progress bar
 * and Pause all; manual pause shows the static two-bar icon plus Resume all /
 * Cancel all; terminal states use static monochrome icons and are dismissible
 * without being recreated. Independent from the Media3 playback notification.
 */
object DownloadNotifier {
  private val notes = ConcurrentHashMap<String, DownloadNote>()

  @Volatile private var queueNotes: List<DownloadNote>? = null
  @Volatile private var queueProgress: Int? = null
  @Volatile private var queueCompleted: Int? = null
  @Volatile private var queueRemaining: Int? = null
  @Volatile private var queueTotal: Int? = null

  fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_DOWNLOADS) != null) return
    val channel = NotificationChannel(
      CHANNEL_DOWNLOADS,
      "Downloads",
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = "Song download progress"
      setShowBadge(false)
    }
    nm.createNotificationChannel(channel)
  }

  private fun iconRes(ctx: Context, name: String, fallback: Int): Int = when (name) {
    // Use direct R references so release resource shrinking keeps these
    // drawables instead of removing them as unreferenced runtime lookups.
    "ic_download_done" -> R.drawable.ic_download_done
    "ic_download_cancelled" -> R.drawable.ic_download_cancelled
    "ic_download_paused" -> R.drawable.ic_download_paused
    "ic_download_retry" -> R.drawable.ic_download_retry
    else -> fallback
  }

  private fun contentIntent(ctx: Context): PendingIntent? =
    ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
      it.putExtra("shubhu_download_action", "open")
      it.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      PendingIntent.getActivity(
        ctx,
        1,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }

  private fun actionIntent(ctx: Context, action: String, request: Int): PendingIntent? =
    ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
      it.putExtra("shubhu_download_action", action)
      it.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      PendingIntent.getActivity(ctx, request, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

  private fun deleteIntent(ctx: Context, signature: String): PendingIntent? {
    val intent = Intent(ctx.applicationContext, DownloadNotificationDismissReceiver::class.java)
      .putExtra("signature", signature)
    return PendingIntent.getBroadcast(
      ctx.applicationContext,
      40,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun stopService(ctx: Context) {
    runCatching {
      ctx.applicationContext.stopService(Intent(ctx.applicationContext, ShubhuDownloadService::class.java))
    }
  }

  private fun hasRunningWork(ctx: Context): Boolean =
    notes.values.any { it.status == "running" } ||
      (queueNotes?.any { it.status == "running" } == true)

  /** Parses the JSON payload from the JS queue manager (object with items). */
  fun syncQueue(ctx: Context, json: String) {
    val trimmed = json.trim()
    var progress: Int? = null
    var completed: Int? = null
    var remaining: Int? = null
    var total: Int? = null
    val array: JSONArray = if (trimmed.startsWith("[")) {
      JSONArray(trimmed)
    } else {
      val root = JSONObject(trimmed.ifEmpty { "{}" })
      if (root.has("progress") && !root.isNull("progress")) progress = root.optInt("progress")
      if (root.has("completed") && !root.isNull("completed")) completed = root.optInt("completed")
      if (root.has("remaining") && !root.isNull("remaining")) remaining = root.optInt("remaining")
      if (root.has("total") && !root.isNull("total")) total = root.optInt("total")
      root.optJSONArray("items") ?: JSONArray()
    }
    queueProgress = progress
    queueCompleted = completed
    queueRemaining = remaining
    queueTotal = total
    queueNotes = (0 until array.length()).map { i ->
      val row = array.getJSONObject(i)
      val state = when (row.optString("status")) {
        "downloading", "publishing" -> "running"
        "completed" -> "done"
        "failed", "unavailable" -> "error"
        "cancelled" -> "cancelled"
        else -> row.optString("status")
      }
      DownloadNote(
        row.optString("title"),
        row.optLong("loaded"),
        row.optLong("total"),
        state,
        row.optString("error").takeIf { it.isNotBlank() },
        row.optString("id"),
      )
    }
    if (queueNotes.isNullOrEmpty()) {
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(NOTIF_DOWNLOADS)
      ctx.applicationContext
        .getSharedPreferences(DOWNLOAD_NOTIF_PREFS, Context.MODE_PRIVATE)
        .edit().remove(KEY_LAST_POSTED).apply()
      stopService(ctx)
      return
    }
    post(ctx)
  }

  fun build(ctx: Context): Notification = compute(ctx).notification

  fun hasActiveWork(ctx: Context): Boolean = hasRunningWork(ctx)

  private fun compute(ctx: Context): BuiltDownloadNotification {
    ensureChannel(ctx)
    val all = (queueNotes ?: notes.values.toList()).map { note ->
      val native = notes[note.id] ?: notes.values.firstOrNull { it.title == note.title }
      if (note.status == "running" && native?.status == "running") {
        note.copy(loaded = native.loaded, total = native.total)
      } else note
    }
    val active = all.filter { it.status == "running" }
    val done = all.filter { it.status == "done" }
    val cancelled = all.filter { it.status == "cancelled" }
    val failed = all.filter { it.status == "error" }
    val waiting = all.filter { it.status == "queued" || it.status == "waiting-network" }
    val paused = all.filter { it.status == "paused" }
    val remaining = active.size + waiting.size + paused.size
    val displayTotal = queueTotal ?: all.size
    val displayDone = queueCompleted ?: done.size
    val displayRemaining = queueRemaining ?: remaining

    var computedProgress = 0
    if (all.isNotEmpty()) {
      var units = done.size.toDouble()
      for (note in all) {
        if ((note.status == "running" || note.status == "paused") && note.total > 0L) {
          units += (note.loaded.toDouble() / note.total.toDouble()).coerceIn(0.0, 1.0)
        }
      }
      computedProgress = ((units / all.size.toDouble()) * 100.0).toInt().coerceIn(0, 100)
      if (done.size < all.size && computedProgress >= 100) computedProgress = 99
    }
    val pct = (queueProgress ?: computedProgress).coerceIn(0, 100)
    val terminalKind: String? = when {
      all.isEmpty() -> null
      remaining > 0 -> null
      cancelled.isNotEmpty() -> "cancelled"
      failed.isNotEmpty() -> "failed"
      done.isNotEmpty() && done.size == all.size -> "done"
      else -> null
    }
    val signature = buildString {
      append(terminalKind ?: "active")
      append('|')
      for (note in all) {
        append(note.title).append(':')
        append(note.status).append(':')
        append(note.loaded).append('/').append(note.total).append(':')
        append(note.error.orEmpty()).append(';')
      }
    }

    val builder = NotificationCompat.Builder(ctx, CHANNEL_DOWNLOADS)
      .setContentIntent(contentIntent(ctx))
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)

    if (active.isNotEmpty()) {
      val what = if (active.size == 1) active[0].title else "${active[0].title} +${active.size - 1} more"
      builder
        .setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle("Downloading $what")
        .setContentText("$pct% · $displayDone/$displayTotal complete · $displayRemaining remaining")
        .setProgress(100, pct, false)
        .setOngoing(true)
        .setAutoCancel(false)
        .addAction(
          android.R.drawable.ic_media_pause,
          "Pause all",
          actionIntent(ctx, "pause", 2),
        )
    } else if (waiting.isNotEmpty() || paused.isNotEmpty()) {
      val network = waiting.any { it.status == "waiting-network" }
      val title = when {
        paused.isNotEmpty() -> "Downloads paused"
        network -> "Waiting for eligible network"
        else -> "Waiting in queue"
      }
      builder
        .setSmallIcon(iconRes(ctx, "ic_download_paused", android.R.drawable.ic_media_pause))
        .setContentTitle(title)
        .setContentText("$pct% · $displayDone/$displayTotal complete · $displayRemaining remaining")
        .setProgress(100, pct, false)
        .setOngoing(false)
        .setAutoCancel(false)
      if (paused.isNotEmpty()) {
        builder.addAction(
          android.R.drawable.ic_media_play,
          "Resume all",
          actionIntent(ctx, "resume", 3),
        )
      }
      builder.addAction(
        iconRes(ctx, "ic_download_cancelled", android.R.drawable.ic_menu_close_clear_cancel),
        "Cancel all",
        actionIntent(ctx, "cancel", 4),
      )
    } else if (terminalKind == "cancelled") {
      val summary = if (failed.isNotEmpty()) {
        "${done.size} completed · ${cancelled.size} cancelled · ${failed.size} failed"
      } else {
        "${done.size} completed · ${cancelled.size} cancelled"
      }
      builder
        .setSmallIcon(iconRes(ctx, "ic_download_cancelled", android.R.drawable.stat_notify_error))
        .setContentTitle("Downloads cancelled")
        .setContentText(summary)
        .setOngoing(false)
        .setAutoCancel(true)
        .setDeleteIntent(deleteIntent(ctx, signature))
        .addAction(
          iconRes(ctx, "ic_download_retry", android.R.drawable.ic_menu_rotate),
          "Retry",
          actionIntent(ctx, "retry", 5),
        )
    } else if (terminalKind == "failed") {
      val first = failed.first()
      builder
        .setSmallIcon(android.R.drawable.stat_notify_error)
        .setContentTitle(if (failed.size == 1) "Download failed" else "${failed.size} downloads failed")
        .setContentText(first.error?.takeIf { it.isNotBlank() } ?: "$displayDone completed · ${failed.size} failed")
        .setOngoing(false)
        .setAutoCancel(true)
        .setDeleteIntent(deleteIntent(ctx, signature))
    } else if (terminalKind == "done") {
      builder
        .setSmallIcon(iconRes(ctx, "ic_download_done", android.R.drawable.stat_sys_download_done))
        .setContentTitle(if (done.size == 1) "1 download complete" else "${done.size} downloads complete")
        .setContentText(if (done.size == 1) done[0].title else "Saved to your library")
        .setOngoing(false)
        .setAutoCancel(true)
        .setDeleteIntent(deleteIntent(ctx, signature))
    } else {
      builder
        .setSmallIcon(iconRes(ctx, "ic_download_paused", android.R.drawable.stat_sys_download))
        .setContentTitle("Shubhu downloads")
        .setContentText("Preparing…")
        .setOngoing(false)
        .setAutoCancel(false)
    }

    return BuiltDownloadNotification(
      notification = builder.build(),
      signature = signature,
      terminal = terminalKind != null,
      hasRunning = active.isNotEmpty(),
    )
  }

  private fun post(ctx: Context) {
    try {
      val state = compute(ctx)
      val prefs = ctx.applicationContext.getSharedPreferences(DOWNLOAD_NOTIF_PREFS, Context.MODE_PRIVATE)
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (state.terminal) {
        if (prefs.contains(KEY_DISMISSED_TERMINAL)) {
          // The user dismissed a terminal notification. Never auto-recreate
          // terminal states; new non-terminal download work clears this flag.
          nm.cancel(NOTIF_DOWNLOADS)
          prefs.edit().remove(KEY_LAST_POSTED).apply()
          stopService(ctx)
          return
        }
      } else {
        prefs.edit().remove(KEY_DISMISSED_TERMINAL).apply()
      }
      val last = prefs.getString(KEY_LAST_POSTED, null)
      if (last != state.signature || state.hasRunning) {
        nm.notify(NOTIF_DOWNLOADS, state.notification)
      }
      prefs.edit().putString(KEY_LAST_POSTED, state.signature).apply()
      if (!state.hasRunning) stopService(ctx)
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "download notification failed", t)
    }
  }

  fun startService(ctx: Context) {
    ensureChannel(ctx)
    runCatching {
      ContextCompat.startForegroundService(
        ctx.applicationContext,
        Intent(ctx.applicationContext, ShubhuDownloadService::class.java),
      )
    }.onFailure { Log.w(NATIVE_TAG, "download service start failed", it) }
  }

  fun begin(key: String, title: String) {
    if (notes.values.none { it.status == "running" }) notes.clear()
    notes[key] = DownloadNote(title, 0, 0, "running", null)
  }

  fun update(
    ctx: Context,
    key: String,
    title: String,
    loaded: Long,
    total: Long,
    status: String,
    error: String?,
  ) {
    notes[key] = DownloadNote(title, loaded, total, status, error)
    post(ctx)
  }
}

class ShubhuDownloadService : Service() {
  override fun onCreate() {
    super.onCreate()
    try {
      startForeground(NOTIF_DOWNLOADS, DownloadNotifier.build(this))
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "download startForeground failed", t)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!DownloadNotifier.hasActiveWork(this)) {
      stopSelf()
      return START_NOT_STICKY
    }
    runCatching {
      startForeground(NOTIF_DOWNLOADS, DownloadNotifier.build(this))
    }
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    // Detach so terminal notifications stay swipe-dismissible and are never
    // promoted back to an ongoing foreground notification.
    runCatching { stopForeground(Service.STOP_FOREGROUND_DETACH) }
    super.onDestroy()
  }
}

// ── JS bridge ────────────────────────────────────────────────────────────────

/**
 * Synchronous bridge exposed to the remote web app as window.ShubhuNative.
 * It drives the native Media3 player directly and resolves/downloads audio
 * with the phone's own network (no CORS, no datacenter IP issues).
 */
class ShubhuNativeBridge(private val activity: MainActivity) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val appContext: Context get() = activity.applicationContext

  private class DownloadState {
    @Volatile var status: String = "running"
    @Volatile var loaded: Long = 0L
    @Volatile var total: Long = 0L
    @Volatile var mimeType: String = "audio/mp4"
    @Volatile var error: String? = null
    @Volatile var cancelled: Boolean = false
    @Volatile var paused: Boolean = false
    val stopped = CountDownLatch(1)
    @Volatile var file: File? = null
    @Volatile var connection: HttpURLConnection? = null
  }

  private val downloads = ConcurrentHashMap<String, DownloadState>()
  private val downloadTitles = ConcurrentHashMap<String, String>()
  private val downloadCollections = ConcurrentHashMap<String, String>()
  @JavascriptInterface
  fun setDownloadCollection(jobId: String?, folder: String?) {
    val id = safeJobId(jobId)
    if (folder.isNullOrBlank()) downloadCollections.remove(id) else downloadCollections[id] = folder
  }
  private val downloadPool = Executors.newFixedThreadPool(2)
  @Volatile private var downloadWakeLock: PowerManager.WakeLock? = null

  private class PublishJob(val file: File, val title: String, val mimeType: String?, val destination: String?)
  private val downloadDestinations = java.util.concurrent.ConcurrentHashMap<String, String>()
  private val publishJobs = ConcurrentHashMap<String, PublishJob>()
  // Publishing can remux or hash a large file. Keep the WebView responsive by
  // finishing on a bounded native worker, then return the verified receipt.
  private val publishPool = Executors.newFixedThreadPool(2)
  private val publishResults = ConcurrentHashMap<String, String>()
  private fun startPublishFinish(jobId: String?, operation: () -> String): String {
    val id = safeJobId(jobId)
    if (id.isEmpty() || id.length > 120) return fail("Invalid publish job id")
    if (publishResults.putIfAbsent(id, "pending") == null) {
      publishPool.execute {
        publishResults[id] = try { operation() } catch (t: Throwable) { fail(t.message ?: "Publishing failed") }
      }
    }
    return JSONObject().put("ok", true).toString()
  }

  @JavascriptInterface
  fun finishPublicPublishAsync(jobId: String?): String = startPublishFinish(jobId) { finishPublicPublish(jobId) }

  @JavascriptInterface
  fun finishDownloadAsync(jobId: String?): String = startPublishFinish(jobId) { finishDownload(jobId) }

  @JavascriptInterface
  fun getPublicPublishResult(jobId: String?): String {
    val id = safeJobId(jobId)
    val result = publishResults[id] ?: return fail("Unknown publish result")
    if (result == "pending") return JSONObject().put("ok", true).put("status", "publishing").toString()
    publishResults.remove(id, result)
    return JSONObject().put("ok", true).put("status", "done").put("result", JSONObject(result)).toString()
  }


  private fun ok(state: JSONObject): String =
    JSONObject().put("ok", true).put("state", state).toString()

  private fun fail(message: String): String =
    JSONObject().put("ok", false).put("error", message).toString()

  private fun stateJson(): JSONObject {
    val s = ShubhuPlayer.currentState()
    val obj = JSONObject()
      .put("status", s.status)
      .put("currentTime", s.currentTime)
      .put("duration", s.duration)
      .put("isPlaying", s.isPlaying)
      .put("buffering", s.buffering)
      .put("rate", s.rate)
      .put("localQueue", s.localQueue)
      .put("localSleepEnded", s.localSleepEnded)
    s.localTrackId?.let { obj.put("localTrackId", it) }
    s.localPreviousId?.let { obj.put("localPreviousId", it) }
    s.localNextId?.let { obj.put("localNextId", it) }
    s.localTransitionReason?.let { obj.put("localTransitionReason", it) }
    if (s.failedLocalIds.isNotEmpty()) obj.put("failedLocalIds", org.json.JSONArray(s.failedLocalIds))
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

  // ── Player commands ──────────────────────────────────────────────────────

  @JavascriptInterface
  fun initialize(): String = onMain {
    Log.i(NATIVE_TAG, "initialize() called")
    requestNotificationPermission()
    ShubhuPlayer.ensure(appContext)
    ShubhuAudioAccess.onJsReady(activity)
    ok(stateJson())
  }

  @JavascriptInterface
  fun setSource(src: String?, title: String?, artist: String?, artworkUrl: String?): String =
    setTrackSource(src, title, artist, artworkUrl, "", null)

  @JavascriptInterface
  fun setTrackSource(src: String?, title: String?, artist: String?, artworkUrl: String?, id: String, album: String?): String = onMain {
    val clean = src?.trim().orEmpty()
    if (clean.isEmpty()) {
      return@onMain fail("src is required")
    }
    Log.i(NATIVE_TAG, "setSource host=${runCatching { URL(clean).host }.getOrDefault("local")} title=$title")
    ShubhuPlayer.setSource(appContext, clean, title, artist, artworkUrl, id, album)
    ok(stateJson())
  }

  @JavascriptInterface
  fun setLocalQueue(items: String, selected: String, position: Double, shuffle: Boolean, repeat: String, sleep: Boolean): String = onMain {
    ShubhuPlayer.setLocalQueue(appContext, org.json.JSONArray(items), selected, position, shuffle, repeat, sleep)
    ok(stateJson())
  }

  @JavascriptInterface
  fun setLocalQueueOptions(shuffle: Boolean, repeat: String, sleep: Boolean): String = onMain {
    ShubhuPlayer.setLocalOptions(shuffle, repeat, sleep)
    ok(stateJson())
  }

  @JavascriptInterface
  fun stepLocalQueue(next: Boolean): String = onMain {
    ShubhuPlayer.stepLocalQueue(next)
    ok(stateJson())
  }

  @JavascriptInterface
  fun swipeLocalQueue(next: Boolean, fromId: String, targetId: String): String = onMain {
    ShubhuPlayer.swipeLocalQueue(next, fromId, targetId)
    ok(stateJson())
  }

  @JavascriptInterface
  fun orderLocalQueue(ids: String): String = onMain {
    ShubhuPlayer.orderLocalQueue(org.json.JSONArray(ids))
    ok(stateJson())
  }

  @JavascriptInterface
  fun play(): String = onMain {
    Log.i(NATIVE_TAG, "play() called")
    requestNotificationPermission()
    ShubhuPlayer.play(appContext)
    ok(stateJson())
  }

  @JavascriptInterface
  fun pause(): String = onMain {
    ShubhuPlayer.pause()
    ok(stateJson())
  }

  @JavascriptInterface
  fun seekTo(position: Double): String = onMain {
    ShubhuPlayer.seekTo(position)
    ok(stateJson())
  }

  @JavascriptInterface
  fun setRate(rate: Double): String = onMain {
    ShubhuPlayer.setRate(rate)
    ok(stateJson())
  }

  @JavascriptInterface
  fun getState(): String = onMain {
    ok(stateJson())
  }

  @JavascriptInterface
  fun diagnostics(): String {
    return try {
      JSONObject()
        .put("ok", true)
        .put("version", 4)
        .put("sdk", Build.VERSION.SDK_INT)
        .put("notificationPermission", hasNotificationPermission())
        .put("hasSession", ShubhuPlayer.hasSession())
        .put("wakeLockHeld", ShubhuPlayer.isWakeLockHeld())
        .toString()
    } catch (t: Throwable) {
      fail(t.message ?: "diagnostics failed")
    }
  }

  @JavascriptInterface
  fun openNotificationSettings(): String {
    return try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, activity.packageName)
      } else {
        Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
          .setData(Uri.parse("package:${activity.packageName}"))
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      JSONObject().put("ok", true).toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Could not open notification settings")
    }
  }

  // ── Local music access (runtime audio permission + MediaStore scanner) ───
  // Android 10-12 uses READ_EXTERNAL_STORAGE; Android 13+ uses
  // READ_MEDIA_AUDIO. The only permission dialog shown here is Android's own.
  // No SAF folder picker is opened during normal permission or scanning.

  @JavascriptInterface
  fun checkAudioPermission(): String = try {
    ShubhuAudioAccess.checkFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not check audio permission")
  }

  @JavascriptInterface
  fun requestAudioPermission(): String = try {
    ShubhuAudioAccess.requestFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not request audio permission")
  }

  @JavascriptInterface
  fun openAudioPermissionSettings(): String = try {
    ShubhuAudioAccess.openSettingsFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not open app settings")
  }

  @JavascriptInterface
  fun scanLocalMusic(): String = try {
    ShubhuAudioAccess.scanFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not scan local music")
  }

  @JavascriptInterface
  fun rescanLocalMusic(): String = try {
    ShubhuAudioAccess.scanFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not rescan local music")
  }

  @JavascriptInterface
  fun getStorageStatus(): String = try {
    ShubhuAudioAccess.storageStatusFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not read storage status")
  }

  @JavascriptInterface
  fun getLastScanResult(): String = try {
    ShubhuAudioScanner.lastResult()?.toString()
      ?: JSONObject()
        .put("ok", false)
        .put("errorCode", "no_scan")
        .put("error", "Local music has not been scanned yet.")
        .put("songs", org.json.JSONArray())
        .put("count", 0)
        .toString()
  } catch (t: Throwable) {
    fail(t.message ?: "Could not read the last scan result")
  }

  /**
   * Future-ready public export for an already stored offline download. Saves
   * into Music/Shubhu/<category>/... through MediaStore (RELATIVE_PATH) without
   * SAF. Existing offline copy is left untouched.
   */
  @JavascriptInterface
  fun exportDownloadedAudio(
    trackId: String?,
    title: String?,
    category: String?,
    folder: String?,
    mimeType: String?,
  ): String = try {
    ShubhuPublicDownloads.publishOfflineCopy(
      appContext,
      trackId.orEmpty(),
      title?.trim().orEmpty().ifEmpty { "Song" },
      category.orEmpty(),
      folder,
      mimeType,
    ).toString()
  } catch (t: Throwable) {
    fail(t.message ?: "Could not save the song in public storage")
  }

  // ── Public Music folder (optional Storage Access Framework fallback) ─────
  // Kept only for explicit advanced folder operations. The normal audio
  // permission and MediaStore scanning flow never launches this picker.
  @JavascriptInterface
  fun publicStorageStatus(): String = try {
    ShubhuPublicStorage.status(appContext)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not read public storage status")
  }

  @JavascriptInterface
  fun requestPublicStorageAccess(): String = try {
    ShubhuPublicStorage.requestFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not open the Music folder picker")
  }

  // ── Download publishing permission (Android 8/9 only asks) ───────────────

  @Volatile private var downloadNetworkPolicy = "both"
  @JavascriptInterface
  fun setDownloadNetworkPolicy(policy: String?) { downloadNetworkPolicy = if (policy == "wifi" || policy == "cellular") policy else "both" }
  private fun eligibleDownloadNetwork(): Boolean { val type = getDownloadNetwork(); return type != "offline" && (downloadNetworkPolicy == "both" || type == downloadNetworkPolicy) }

  @JavascriptInterface
  fun getDownloadNetwork(): String = try {
    val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val capabilities = cm.getNetworkCapabilities(cm.activeNetwork)
    when {
      capabilities == null || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) -> "offline"
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
      else -> "unknown"
    }
  } catch (_: Exception) { "offline" }

  @JavascriptInterface
  fun setDownloadQueueState(json: String?) {
    if (json != null && hasNotificationPermission()) runCatching { DownloadNotifier.syncQueue(appContext, json) }
  }

  @JavascriptInterface
  fun consumeDownloadAction(): String = activity.takeDownloadAction()

  /** Return real file size only for the recorded managed music path. */
  @JavascriptInterface
  fun getManagedDownloadBytes(rawUri: String?, path: String?): Double = try {
    val uri = Uri.parse(rawUri ?: "")
    val bytes = if (uri.scheme == "content" && uri.authority == "media" && Build.VERSION.SDK_INT >= 29) {
      appContext.contentResolver.query(uri, arrayOf(MediaStore.Audio.Media.RELATIVE_PATH, MediaStore.Audio.Media.DISPLAY_NAME, MediaStore.Audio.Media.SIZE), null, null, null)?.use { c ->
        if (!c.moveToFirst()) -1L else {
          val folder = c.getString(0) ?: ""
          val name = c.getString(1) ?: ""
          if (folder.startsWith("Music/Shubhu/Downloads/") && path?.endsWith(folder + name) == true) c.getLong(2) else -1L
        }
      } ?: -1L
    } else if (uri.scheme == "file" && Build.VERSION.SDK_INT < 29) {
      val file = File(uri.path ?: "").canonicalFile
      val root = File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_MUSIC), "Shubhu/Downloads").canonicalFile
      if (file.path.startsWith(root.path + File.separator) && file.isFile) file.length() else -1L
    } else -1L
    bytes.toDouble()
  } catch (_: Throwable) { -1.0 }

  /** Only delete the exact Shubhu-managed file recorded at publication. */
  @JavascriptInterface
  fun deleteManagedDownload(rawUri: String?, path: String?): String = try {
    val uri = Uri.parse(rawUri ?: "")
    if (uri.scheme == "content" && uri.authority == "media" && Build.VERSION.SDK_INT >= 29) {
      val resolver = appContext.contentResolver
      val valid = resolver.query(uri, arrayOf(MediaStore.Audio.Media.RELATIVE_PATH, MediaStore.Audio.Media.DISPLAY_NAME, MediaStore.MediaColumns.OWNER_PACKAGE_NAME), null, null, null)?.use { c ->
        if (!c.moveToFirst()) true else {
          val folder = c.getString(0) ?: ""
          val name = c.getString(1) ?: ""
          folder.startsWith("Music/Shubhu/Downloads/") && c.getString(2) == appContext.packageName && path?.endsWith(folder + name) == true
        }
      } ?: false
      if (!valid) fail("Not a verified Shubhu download") else {
        resolver.delete(uri, null, null)
        JSONObject().put("ok", true).toString()
      }
    } else if (uri.scheme == "file" && Build.VERSION.SDK_INT < 29) {
      val file = File(uri.path ?: "").canonicalFile
      val root = File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_MUSIC), "Shubhu/Downloads").canonicalFile
      if (!file.path.startsWith(root.path + File.separator) || path?.endsWith(file.path.substringAfter("/Music/").let { "Music/" + it }) != true) fail("Not a Shubhu download")
      else JSONObject().put("ok", !file.exists() || file.delete()).toString()
    } else fail("Unsupported download URI")
  } catch (t: Throwable) { fail(t.message ?: "Could not delete download") }

  // ── Managed lyrics sidecars (.lyrics.json) beside published audio ──────────

  @JavascriptInterface
  fun writeManagedLyricsSidecar(audioUri: String?, audioPath: String?, json: String?): String = try {
    ShubhuPublicDownloads.writeLyricsSidecar(appContext, audioUri.orEmpty(), audioPath, json.orEmpty())
      .toString()
  } catch (t: Throwable) {
    fail(t.message ?: "Could not write the lyrics file")
  }

  @JavascriptInterface
  fun readManagedLyricsSidecar(audioUri: String?, audioPath: String?): String = try {
    ShubhuPublicDownloads.readLyricsSidecar(appContext, audioUri.orEmpty(), audioPath).toString()
  } catch (t: Throwable) {
    fail(t.message ?: "Could not read the lyrics file")
  }

  @JavascriptInterface
  fun deleteManagedLyricsSidecar(audioUri: String?, audioPath: String?): String = try {
    ShubhuPublicDownloads.deleteLyricsSidecar(appContext, audioUri.orEmpty(), audioPath).toString()
  } catch (t: Throwable) {
    fail(t.message ?: "Could not delete the lyrics file")
  }

  @JavascriptInterface
  fun startVoiceInput(languageTag: String?): String = try {
    activity.startVoiceInput(languageTag)
    JSONObject().put("ok", true).toString()
  } catch (t: Throwable) {
    fail(t.message ?: "Voice input unavailable")
  }

  // ── Secure storage for the user's own Gemini API key ──────────────────────
  // Android Keystore-backed AES-GCM; the encrypted value lives in app-private
  // SharedPreferences. The key is never readable outside this app.

  private val securePrefs by lazy { appContext.getSharedPreferences("shubhu_secure_secrets", Context.MODE_PRIVATE) }

  private fun secretCipher(): javax.crypto.Cipher {
    val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    val alias = "shubhu_secret_key_v1"
    if (!keyStore.containsAlias(alias)) {
      val generator = javax.crypto.KeyGenerator.getInstance("AES", "AndroidKeyStore")
      generator.init(
        android.security.keystore.KeyGenParameterSpec.Builder(alias, android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
          .build(),
      )
      generator.generateKey()
    }
    val key = keyStore.getKey(alias, null) as javax.crypto.SecretKey
    return javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply { init(javax.crypto.Cipher.ENCRYPT_MODE, key) }
  }

  @JavascriptInterface
  fun secureSetSecret(name: String?, value: String?): String {
    return try {
      val keyName = name?.trim().orEmpty()
      val secret = value.orEmpty()
      if (keyName.isEmpty() || secret.isEmpty()) return fail("Invalid secret")
      val cipher = secretCipher()
      val encrypted = cipher.doFinal(secret.toByteArray(Charsets.UTF_8))
      val payload = JSONObject()
        .put("iv", android.util.Base64.encodeToString(cipher.iv, android.util.Base64.NO_WRAP))
        .put("data", android.util.Base64.encodeToString(encrypted, android.util.Base64.NO_WRAP))
        .toString()
      val ok = securePrefs.edit().putString("v1_$keyName", payload).commit()
      if (!ok) fail("Secure storage could not save the key") else JSONObject().put("ok", true).toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Secure storage is unavailable")
    }
  }

  @JavascriptInterface
  fun secureGetSecret(name: String?): String {
    return try {
      val keyName = name?.trim().orEmpty()
      if (keyName.isEmpty()) return fail("Invalid secret")
      val raw = securePrefs.getString("v1_$keyName", null)
      if (raw.isNullOrBlank()) return JSONObject().put("ok", true).toString()
      val payload = JSONObject(raw)
      val iv = android.util.Base64.decode(payload.optString("iv"), android.util.Base64.NO_WRAP)
      val data = android.util.Base64.decode(payload.optString("data"), android.util.Base64.NO_WRAP)
      val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore")
      keyStore.load(null)
      val key = keyStore.getKey("shubhu_secret_key_v1", null) as? javax.crypto.SecretKey
        ?: return fail("Secure storage is unavailable")
      val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(javax.crypto.Cipher.DECRYPT_MODE, key, javax.crypto.spec.GCMParameterSpec(128, iv))
      }
      val value = String(cipher.doFinal(data), Charsets.UTF_8)
      JSONObject().put("ok", true).put("value", value).toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Secure storage is unavailable")
    }
  }

  @JavascriptInterface
  fun secureDeleteSecret(name: String?): String {
    return try {
      val keyName = name?.trim().orEmpty()
      if (keyName.isEmpty()) return fail("Invalid secret")
      val ok = securePrefs.edit().remove("v1_$keyName").commit()
      if (ok) JSONObject().put("ok", true).toString() else fail("Could not remove the key")
    } catch (t: Throwable) {
      fail(t.message ?: "Could not remove the key")
    }
  }

  @JavascriptInterface
  fun getDownloadPermissionStatus(): String = try {
    ShubhuDownloadAccess.statusFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not read download permission status")
  }

  @JavascriptInterface
  fun requestDownloadPermission(): String = try {
    ShubhuDownloadAccess.requestFromBridge(activity)
  } catch (t: Throwable) {
    fail(t.message ?: "Could not request download permission")
  }

  @JavascriptInterface
  fun verifyPublicDownload(uri: String, bytes: Double): String {
    val verified = bytes.isFinite() && ShubhuPublicDownloads.hasPublicCopy(appContext, uri, bytes.toLong())
    return JSONObject().put("ok", true).put("verified", verified).toString()
  }

  @JavascriptInterface
  fun retireSongFolderCopy(oldUri: String, newUri: String, title: String): Boolean =
    ShubhuPublicDownloads.retireSongFolderCopy(appContext, oldUri, newUri, title)

  // ── Public publish of bytes the web layer already downloaded ─────────────
  // Direct-URL sources (not resolved by the native YouTube resolver) arrive in
  // the web layer first. These chunk calls hand the same bytes to the MediaStore
  // publisher so they also land in Music/Shubhu/Downloads.

  @JavascriptInterface
  fun beginPublicPublish(jobId: String?, title: String?, mimeType: String?): String =
    beginCollectionPublish(jobId, title, mimeType, null)

  @JavascriptInterface
  fun beginCollectionPublish(jobId: String?, title: String?, mimeType: String?, destination: String?): String {
    return try {
      val id = safeJobId(jobId)
      if (id.isEmpty() || id.length > 120) {
        fail("Invalid publish job id")
      } else if (publishResults[id] == "pending") {
        fail("Public publishing is already running")
      } else {
        publishResults.remove(id)
        publishJobs.remove(id)?.file?.let { runCatching { it.delete() } }
        val dir = File(appContext.cacheDir, "public-publish").apply { mkdirs() }
        val file = File(dir, "$id.part")
        runCatching { file.delete() }
        if (!file.createNewFile()) {
          fail("Could not create the publish file")
        } else {
          publishJobs[id] = PublishJob(file, title?.trim().orEmpty().ifEmpty { "Song" }, mimeType, destination)
          JSONObject().put("ok", true).toString()
        }
      }
    } catch (t: Throwable) {
      fail(t.message ?: "Could not start public publishing")
    }
  }

  @JavascriptInterface
  fun appendPublicPublishChunk(jobId: String?, base64Chunk: String?): String {
    return try {
      val id = safeJobId(jobId)
      val job = publishJobs[id]
      if (job == null) {
        fail("Unknown publish job")
      } else {
        val bytes = Base64.decode(base64Chunk ?: "", Base64.DEFAULT)
        java.io.FileOutputStream(job.file, true).use { it.write(bytes) }
        JSONObject().put("ok", true).put("bytes", job.file.length()).toString()
      }
    } catch (t: Throwable) {
      fail(t.message ?: "Could not write the publish chunk")
    }
  }

  @JavascriptInterface
  fun finishPublicPublish(jobId: String?): String {
    val id = safeJobId(jobId)
    val job = publishJobs.remove(id) ?: return fail("Unknown publish job")
    return try {
      val result = ShubhuPublicDownloads.publishDownload(appContext, job.title, job.file, job.mimeType, job.destination)
      Log.i(
        NATIVE_TAG,
        "finishPublicPublish id=$id ok=${result.optBoolean("ok")} path=${result.optString("publicPath")} error=${result.optString("error")}",
      )
      result.toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Could not publish the download")
    } finally {
      runCatching { job.file.delete() }
    }
  }

  @JavascriptInterface
  fun cancelPublicPublish(jobId: String?): String {
    val id = safeJobId(jobId)
    publishJobs.remove(id)?.file?.let { runCatching { it.delete() } }
    return JSONObject().put("ok", true).toString()
  }

  // ── Stream resolution (phone IP) ─────────────────────────────────────────

  @JavascriptInterface
  fun resolveStream(videoId: String?, quality: String?): String {
    val id = videoId?.trim().orEmpty()
    if (id.length != 11) {
      return fail("Invalid videoId")
    }
    return try {
      val t0 = System.currentTimeMillis()
      val pick = YtResolver.resolve(id, quality ?: "medium")
      Log.i(
        NATIVE_TAG,
        "resolveStream ok video=$id quality=${quality ?: "medium"} client=${pick.clientName} itag=${pick.itag} mime=${pick.mimeType} ms=${System.currentTimeMillis() - t0} host=${runCatching { URL(pick.url).host }.getOrDefault("?")}",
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
   * On-device diagnostic: resolves a video with the client walk and reports
   * what the media link answers for a 512 KB start range and for a read past
   * the first megabyte (YouTube caps some unverified sessions there).
   */
  @JavascriptInterface
  fun selfTest(videoId: String?, quality: String?): String {
    val id = videoId?.trim().orEmpty()
    val out = JSONObject().put("bridge", true).put("sdk", Build.VERSION.SDK_INT)
    if (id.length != 11) return out.put("ok", false).put("error", "Invalid videoId").toString()
    val t0 = System.currentTimeMillis()
    try {
      val pick = YtResolver.resolve(id, quality ?: "medium", fresh = true)
      out.put("resolveMs", System.currentTimeMillis() - t0)
      out.put("client", pick.clientName)
      out.put("itag", pick.itag)
      out.put("mimeType", pick.mimeType)
      out.put("bitrate", pick.bitrate)
      out.put("host", runCatching { URL(pick.url).host }.getOrDefault("?"))
      out.put("probe512k", YtResolver.probeAt(pick, 0L, 512L * 1024L, 16L * 1024L))
      out.put("probe1mb", YtResolver.probeAt(pick, 1_048_576L, 64L * 1024L))
    } catch (t: Throwable) {
      out.put("resolveError", t.message ?: t.toString())
    }
    val text = out.put("ok", true).toString()
    Log.i(NATIVE_TAG, "selfTest $text")
    return text
  }

  /**
   * Plays any direct audio URL through the same native ExoPlayer + MediaSession
   * stack. Used to verify background playback independently of YouTube.
   */
  @JavascriptInterface
  fun playDirectUrl(url: String?, title: String?, artist: String?, artworkUrl: String?): String = onMain {
    val clean = url?.trim().orEmpty()
    if (clean.isEmpty()) return@onMain fail("url is required")
    Log.i(NATIVE_TAG, "playDirectUrl host=${runCatching { URL(clean).host }.getOrDefault("local")} title=$title")
    requestNotificationPermission()
    ShubhuPlayer.setSource(appContext, clean, title ?: "Test Song", artist ?: "Test Artist", artworkUrl)
    ShubhuPlayer.play(appContext)
    ok(stateJson())
  }

  // ── Offline audio files (downloaded songs → ExoPlayer) ───────────────────

  /**
   * Stores a downloaded song as a real file so ExoPlayer can play it offline
   * (and in the background) without any network request. Called in chunks.
   */
  @JavascriptInterface
  fun uploadLocalAudio(trackId: String?, offset: Double, base64Chunk: String?, last: Boolean): String {
    val id = trackId?.trim().orEmpty()
    if (id.isEmpty() || id.length > 240) return fail("Invalid track id")
    return try {
      val file = stagedAudioFile(id)
      val partial = File(file.parentFile, "${file.name}.part")
      val bytes = Base64.decode(base64Chunk ?: "", Base64.DEFAULT)
      RandomAccessFile(partial, "rw").use { raf ->
        val start = if (offset.isFinite() && offset > 0.0) offset.toLong() else 0L
        if (start == 0L) raf.setLength(0L)
        if (raf.length() != start) throw IOException("Offline audio upload is incomplete")
        raf.seek(start)
        raf.write(bytes)
      }
      val out = JSONObject().put("ok", true).put("bytes", partial.length())
      if (last) {
        if (!partial.renameTo(file)) throw IOException("Could not finalize offline audio")
        out.put("localUrl", Uri.fromFile(file).toString())
      }
      out.toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Could not store local audio")
    }
  }

  private fun stagedAudioFile(id: String): File {
    val key = java.security.MessageDigest.getInstance("SHA-256").digest(id.toByteArray())
      .joinToString("") { "%02x".format(it.toInt() and 255) }
    val dir = File(appContext.cacheDir, "offline-playback").apply { mkdirs() }
    return File(dir, "$key.audio")
  }

  @JavascriptInterface
  fun lookupLocalAudio(key: String, size: Double): String {
    if (key.isBlank() || key.length > 240 || !size.isFinite() || size <= 0) return fail("Invalid audio key")
    val file = stagedAudioFile(key)
    val result = JSONObject().put("ok", true)
    if (file.isFile && file.length() == size.toLong()) result.put("localUrl", Uri.fromFile(file).toString())
    return result.toString()
  }

  // ── On-device downloads ──────────────────────────────────────────────────

  private fun safeJobId(raw: String?): String {
    val id = raw?.trim().orEmpty()
    if (id.isEmpty() || id.length > 240) return ""
    if (id.length <= 120 && id.matches(Regex("[A-Za-z0-9_.-]+"))) return id
    return "id-" + java.security.MessageDigest.getInstance("SHA-256").digest(id.toByteArray())
      .joinToString("") { "%02x".format(it.toInt() and 255) }
  }

  @JavascriptInterface
  fun setDownloadTitle(jobId: String?, title: String?) {
    val id = safeJobId(jobId)
    if (id.isNotEmpty() && id.length <= 120) {
      downloadTitles[id] = title?.trim().orEmpty().ifEmpty { "Song" }
    }
  }

  @JavascriptInterface
  fun setDownloadDestination(jobId: String?, destination: String?) {
    val id = safeJobId(jobId)
    if (id.isEmpty()) return
    if (destination.isNullOrBlank()) downloadDestinations.remove(id)
    else downloadDestinations[id] = destination
  }

  @JavascriptInterface
  fun startDownload(jobId: String?, videoId: String?, quality: String?): String {
    val video = videoId?.trim().orEmpty()
    val safeId = safeJobId(jobId)
    if (safeId.isEmpty() || safeId.length > 120) return fail("Invalid download job id")
    if (video.length != 11) return fail("Invalid videoId")
    if (!eligibleDownloadNetwork()) return fail("Network unavailable for downloads")
    val existing = downloads[safeId]
    if (existing != null && existing.status == "running" && !existing.cancelled) {
      return JSONObject().put("ok", true).put("status", "running").toString()
    }
    val state = DownloadState()
    downloads[safeId] = state
    val title = downloadTitles[safeId] ?: "Song"
    val q = quality ?: "medium"
    DownloadNotifier.begin(safeId, title)
    DownloadNotifier.update(appContext, safeId, title, 0, 0, "running", null)
    DownloadNotifier.startService(appContext)
    acquireDownloadWakeLock()
    downloadPool.execute {
      existing?.stopped?.await()
      runDownload(safeId, video, q, state, title)
    }
    return JSONObject().put("ok", true).put("status", "running").toString()
  }

  @JavascriptInterface
  fun getDownloadState(jobId: String?): String {
    val state = downloads[safeJobId(jobId)] ?: return fail("Unknown download job")
    return JSONObject()
      .put("ok", true)
      .put("status", if (state.paused) "paused" else state.status)
      .put("loaded", state.loaded)
      .put("total", state.total)
      .put("mimeType", state.mimeType)
      .apply { if (!state.error.isNullOrBlank()) put("error", state.error) }
      .toString()
  }

  @JavascriptInterface
  fun readDownloadChunk(jobId: String?, offset: Double, length: Int): String {
    val state = downloads[safeJobId(jobId)] ?: return fail("Unknown download job")
    val file = state.file ?: return fail("Download file is not ready")
    if (!file.exists()) return fail("Download file is missing")
    val start = if (offset.isFinite() && offset > 0) offset.toLong() else 0L
    val max = if (length in 1..1048576) length else 524288
    return try {
      RandomAccessFile(file, "r").use { raf ->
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
    val id = safeJobId(jobId)
    val state = downloads.remove(id) ?: return JSONObject().put("ok", true).toString()
    val destination = downloadDestinations.remove(id)
    val wasDone = state.status == "done" && !state.cancelled
    val tempFile = state.file
    state.cancelled = true
    if (state.status == "running" || state.status == "done") state.status = "done"
    runCatching { state.connection?.disconnect() }
    state.file = null
    // Keep the existing download flow working: the frontend has already read
    // the temp file in chunks before calling finishDownload. Now publish the
    // same completed file into public Music/Shubhu/Downloads/<Collection>/ via
    // MediaStore, then remove the app-private temp copy so no duplicate
    // permanent copy is kept. The public copy survives uninstall.
    var publicResult: JSONObject? = null
    if (wasDone && tempFile != null && tempFile.exists() && tempFile.length() >= 1024L) {
      publicResult = ShubhuPublicDownloads.publishDownload(
        appContext,
        downloadTitles[id] ?: "Song",
        tempFile,
        state.mimeType,
        destination ?: downloadCollections.remove(id),
      )
      Log.i(NATIVE_TAG, "finishDownload id=$id public=${publicResult.optBoolean("ok")} path=${publicResult.optString("publicPath")} error=${publicResult.optString("error")}")
    }
    if (wasDone) {
      runCatching { tempFile?.delete() }
      runCatching { downloadPartialMetadata(id).delete() }
      runCatching { tempFile?.let { File(it.parentFile, it.nameWithoutExtension + ".meta").delete() } }
    } else if (tempFile != null && tempFile.exists() && tempFile.length() < 1024L) {
      runCatching { tempFile.delete() }
      runCatching { File(tempFile.parentFile, tempFile.nameWithoutExtension + ".meta").delete() }
    }
    // Cancelled/errored partial data with useful bytes is kept so a later
    // retry can reuse it; the 12-hour cleanup removes abandoned files.
    return JSONObject()
      .put("ok", true)
      .apply { if (publicResult != null) put("public", publicResult) }
      .toString()
  }

  @JavascriptInterface
  fun cancelDownload(jobId: String?): String {
    val id = safeJobId(jobId)
    val state = downloads[id]
    if (state?.status == "done") return JSONObject().put("ok", true).toString()
    downloadDestinations.remove(id)
    runCatching { downloadPartialMetadata(id).delete() }
    if (state == null) return JSONObject().put("ok", true).toString()
    state.paused = false
    state.cancelled = true
    if (state.status == "running") state.status = "cancelled"
    runCatching { state.connection?.disconnect() }
    val title = downloadTitles[id] ?: "Song"
    DownloadNotifier.update(appContext, id, title, state.loaded, state.total, "cancelled", null)
    return JSONObject().put("ok", true).toString()
  }

  @JavascriptInterface
  fun pauseDownload(jobId: String?): String {
    val id = safeJobId(jobId)
    downloadDestinations.remove(id)
    downloads[id]?.let { state ->
      state.paused = true
      state.cancelled = true
      runCatching { state.connection?.disconnect() }
    }
    return JSONObject().put("ok", true).toString()
  }

  private fun downloadPartialMetadata(id: String): File =
    File(File(appContext.filesDir, "shubhu-downloads"), "$id.json")

  private fun acquireDownloadWakeLock() {
    try {
      var lock = downloadWakeLock
      if (lock == null) {
        val pm = appContext.getSystemService(Context.POWER_SERVICE) as PowerManager
        lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "shubhu:downloads").apply {
          setReferenceCounted(false)
        }
        downloadWakeLock = lock
      }
      lock.acquire(30 * 60 * 1000L)
    } catch (_: Throwable) {
      // Best effort; the foreground download service keeps the process alive.
    }
  }

  private fun releaseDownloadWakeLockIfIdle() {
    val anyRunning = downloads.values.any { it.status == "running" }
    if (anyRunning) return
    try {
      downloadWakeLock?.takeIf { it.isHeld }?.release()
    } catch (_: Throwable) {
      // ignore
    }
  }

  private fun runDownload(
    safeId: String,
    videoId: String,
    quality: String,
    state: DownloadState,
    title: String,
  ) {
    var finalStatus = "error"
    var finalError: String? = "Download failed"
    var etag: String? = null
    var itag = -1
    val metadata = downloadPartialMetadata(safeId)
    try {
      if (!eligibleDownloadNetwork()) throw IOException("Network unavailable for downloads")
      var pick = YtResolver.resolve(videoId, quality)
      itag = pick.itag
      state.mimeType = pick.mimeType
      if (state.cancelled) {
        state.status = "cancelled"
        finalStatus = "cancelled"
        finalError = null
        return
      }
      val dir = File(appContext.filesDir, "shubhu-downloads").apply { mkdirs() }
      // Clean up old temp files from interrupted downloads.
      runCatching {
        val cutoff = System.currentTimeMillis() - 12 * 60 * 60 * 1000L
        dir.listFiles()?.forEach { f ->
          if (f.isFile && f.lastModified() < cutoff && f.name != "$safeId.bin" && f.name != "$safeId.meta") f.delete()
        }
      }
      val file = File(dir, "$safeId.bin")
      val metaFile = File(dir, "$safeId.meta")
      val previousMeta = runCatching { if (metaFile.isFile) metaFile.readText() else null }.getOrNull()
      val storedItag = previousMeta?.split('|')?.getOrNull(2)
      val canResume = file.isFile && file.length() >= 1024L && storedItag?.toIntOrNull() == pick.itag
      if (!canResume) runCatching { file.delete() }
      runCatching {
        metaFile.parentFile?.mkdirs()
        metaFile.writeText("$videoId|$quality|${pick.itag}|${pick.mimeType}")
      }
      state.file = file

      // Fetch in the same 512 KB range pieces the player uses; the headers are
      // the ones of the client that minted the URL. A refused piece triggers a
      // fresh resolve and the download continues at the same byte offset.
      var offset = if (canResume) file.length() else 0L
      var total = -1L
      if (offset > 0L) state.loaded = offset
      val saved = runCatching { JSONObject(metadata.readText()) }.getOrNull()
      val validator = saved?.optString("etag").orEmpty()
      if (saved != null && saved.optString("video") == videoId && saved.optString("quality") == quality &&
          saved.optInt("itag") == itag && saved.optString("mime") == pick.mimeType &&
          validator.startsWith("\"") && validator.endsWith("\"") &&
          file.length() in 1L until saved.optLong("total") && saved.optLong("bytes") == file.length()) {
        etag = validator
        offset = file.length()
        total = saved.optLong("total")
        state.loaded = offset
        state.total = total
      }
      metadata.delete()
      var validatingResume = offset > 0
      var renews = 0
      var finished = false
      var lastNotifyAt = 0L
      var failure: String? = null

      RandomAccessFile(file, "rw").use { out ->
        out.setLength(offset)
        out.seek(offset)
        var mayRestart = true
        fun restartTransfer() {
          validatingResume = false
          etag = null
          offset = 0
          total = -1
          state.loaded = 0
          state.total = 0
          out.setLength(0)
          out.seek(0)
          mayRestart = false
        }
        while (!finished && failure == null && !state.cancelled) {
          if (!eligibleDownloadNetwork()) {
            state.paused = true
            state.cancelled = true
            throw IOException("Network unavailable for downloads")
          }
          if (total > 0L && offset >= total) {
            finished = true
            break
          }
          val want = YtResolver.CHUNK_BYTES
          var connection: HttpURLConnection? = null
          try {
            val c = URL(pick.url).openConnection() as HttpURLConnection
            connection = c
            state.connection = c
            c.requestMethod = "GET"
            c.connectTimeout = 15000
            c.readTimeout = 25000
            c.instanceFollowRedirects = true
            for ((k, v) in pick.headers) c.setRequestProperty(k, v)
            if (!pick.headers.containsKey("User-Agent")) {
              c.setRequestProperty("User-Agent", "Shubhu/1.0 (Android)")
            }
            c.setRequestProperty("Range", "bytes=$offset-${offset + want - 1}")
            c.setRequestProperty("Accept-Encoding", "identity")
            if (offset > 0 && etag != null) c.setRequestProperty("If-Range", etag)
            val code = c.responseCode
            if (code !in 200..299) {
              if ((code == 403 || code == 404 || code == 410) && renews < 2) {
                renews++
                Log.i(NATIVE_TAG, "download re-resolve after HTTP $code job=$safeId offset=$offset")
                val fresh = YtResolver.resolve(videoId, quality, fresh = true)
                if (offset > 0L && (fresh.itag != pick.itag || fresh.mimeType != pick.mimeType)) {
                  if (!mayRestart) {
                    failure = "Audio format changed during download; retry the complete file."
                    break
                  }
                  restartTransfer()
                }
                pick = fresh
                itag = fresh.itag
                state.mimeType = fresh.mimeType
                continue
              }
              if (validatingResume && code == 416 && mayRestart) {
                restartTransfer()
                continue
              }
              failure = "The audio source refused the download (HTTP $code)."
              break
            }
            val straight = code == 200
            val responseMime = c.getHeaderField("Content-Type").orEmpty().substringBefore(';').lowercase()
            if (responseMime.startsWith("text/") || responseMime == "application/json") {
              failure = "The audio source returned a non-audio response."
              break
            }
            val range = Regex("""bytes (\d+)-(\d+)/(\d+)""").matchEntire(c.getHeaderField("Content-Range").orEmpty())
            val rangeStart = range?.groupValues?.get(1)?.toLongOrNull()
            val rangeEnd = range?.groupValues?.get(2)?.toLongOrNull()
            val rangeTotal = range?.groupValues?.get(3)?.toLongOrNull()
            val responseTag = c.getHeaderField("ETag")?.takeIf { it.startsWith("\"") && it.endsWith("\"") }
            val matchingRange = code == 206 && rangeStart == offset && rangeEnd != null && rangeTotal != null &&
              rangeEnd >= offset && rangeEnd < rangeTotal && rangeEnd - offset < want &&
              (total <= 0 || total == rangeTotal) && (etag == null || etag == responseTag)
            if (offset > 0L && !matchingRange && mayRestart) {
              restartTransfer()
              continue
            }
            validatingResume = false
            if (offset > 0L && straight) {
              failure = "Audio source ignored the resume range; retry the complete file."
              break
            }
            if (!straight && !matchingRange) {
              failure = "Audio source returned an unexpected byte range."
              break
            }
            if (!straight) {
              total = rangeTotal!!
              if (offset == 0L) etag = responseTag
            } else {
              total = c.getHeaderField("Content-Length")?.toLongOrNull() ?: -1
            }
            state.total = total.coerceAtLeast(0L)
            val expected = if (straight) total else rangeEnd!! - offset + 1L
            c.inputStream.use { input ->
              val buf = ByteArray(64 * 1024)
              var pieceRead = 0L
              while (true) {
                if (state.cancelled) break
                if (!eligibleDownloadNetwork()) {
                  state.paused = true
                  state.cancelled = true
                  throw IOException("Network unavailable for downloads")
                }
                if (expected >= 0L && pieceRead >= expected) break
                val limit = if (expected >= 0L) minOf(buf.size.toLong(), expected - pieceRead).toInt() else buf.size
                val read = input.read(buf, 0, limit)
                if (read < 0) break
                if (read == 0) continue
                out.write(buf, 0, read)
                pieceRead += read
                offset += read
                state.loaded = offset
                val now = System.currentTimeMillis()
                if (now - lastNotifyAt >= 400L) {
                  lastNotifyAt = now
                  DownloadNotifier.update(
                    appContext, safeId, title, state.loaded, state.total, "running", null,
                  )
                }
              }
              if (!state.cancelled && expected >= 0 && pieceRead != expected) {
                failure = "The audio response stopped before all requested bytes arrived."
              }
              if (straight || (total > 0L && offset == total)) {
                finished = true
                if (total <= 0L) {
                  total = offset
                  state.total = total
                }
              }
            }
          } finally {
            runCatching { connection?.disconnect() }
            state.connection = null
          }
        }
      }

      if (state.cancelled) {
        state.status = "cancelled"
        finalStatus = "cancelled"
        finalError = null
        return
      }
      if (failure != null) {
        state.error = failure
        state.status = "error"
        finalError = failure
        return
      }
      if (total > 0L && offset < total) {
        state.error = "The download stopped early ($offset/$total bytes)."
        state.status = "error"
        finalError = state.error
        return
      }
      if (offset < 1024L) {
        state.error = "The audio source returned an empty file."
        state.status = "error"
        finalError = state.error
        return
      }
      state.loaded = offset
      state.status = "done"
      finalStatus = "done"
      finalError = null
    } catch (t: Throwable) {
      if (state.cancelled) {
        state.status = "cancelled"
        finalStatus = "cancelled"
        finalError = null
      } else {
        state.error = t.message ?: "Download failed"
        state.status = "error"
        finalError = state.error
      }
    } finally {
      if (state.paused) {
        val file = state.file
        if (file != null && etag != null && file.length() in 1L until state.total) {
          runCatching {
            metadata.writeText(JSONObject().put("video", videoId).put("quality", quality)
              .put("itag", itag).put("mime", state.mimeType).put("etag", etag)
              .put("bytes", file.length()).put("total", state.total).toString())
          }
        } else {
          runCatching { file?.delete() }
        }
      }
      try {
        if (downloads[safeId] === state) {
          DownloadNotifier.update(
            appContext, safeId, title, state.loaded, state.total,
            if (state.paused) "paused" else finalStatus, finalError,
          )
        }
        releaseDownloadWakeLockIfIdle()
      } finally {
        state.stopped.countDown()
      }
    }
  }
}
