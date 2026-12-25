package com.shubhu.music

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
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
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val NATIVE_TAG = "ShubhuNative"
private const val CHANNEL_PLAYBACK = "shubhu_playback"
private const val NOTIF_PLAYBACK = 9501
private const val CHANNEL_DOWNLOADS = "shubhu_downloads"
private const val NOTIF_DOWNLOADS = 9502

class MainActivity : TauriActivity() {
  private var shubhuWebView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    shubhuWebView = webView
    ShubhuPlayer.attachWebView(webView)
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

// ── Native playback (ExoPlayer + MediaSession + foreground MediaSessionService) ──

data class NativePlayerState(
  val status: String,
  val currentTime: Double,
  val duration: Double,
  val isPlaying: Boolean,
  val buffering: Boolean,
  val rate: Double,
  val error: String? = null,
)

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

    val httpFactory = DefaultHttpDataSource.Factory()
      .setConnectTimeoutMs(15000)
      .setReadTimeoutMs(20000)
      .setAllowCrossProtocolRedirects(true)
      // YouTube's Android audio URLs may require a Range header. ExoPlayer
      // omits it at position 0, and googlevideo then answers HTTP 403.
      .setDefaultRequestProperties(mapOf("Range" to "bytes=0-"))
    val dataSourceFactory = DefaultDataSource.Factory(ctx, httpFactory)
    val mediaSourceFactory = DefaultMediaSourceFactory(ctx).setDataSourceFactory(dataSourceFactory)

    val p = ExoPlayer.Builder(ctx).setMediaSourceFactory(mediaSourceFactory).build()
    val attrs = AudioAttributes.Builder()
      .setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
      .build()
    // true = let ExoPlayer handle audio focus (pause on calls, duck for alerts).
    p.setAudioAttributes(attrs, true)
    p.setHandleAudioBecomingNoisy(true)
    p.setWakeMode(C.WAKE_MODE_LOCAL)

    val wrapped = object : ForwardingPlayer(p) {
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

      override fun seekToNext() { notifyJs("next") }
      override fun seekToNextMediaItem() { notifyJs("next") }
      override fun seekToPrevious() { notifyJs("previous") }
      override fun seekToPreviousMediaItem() { notifyJs("previous") }
    }

    p.addListener(object : Player.Listener {
      override fun onPlayerError(error: PlaybackException) {
        lastError = error.message ?: "Playback error"
        Log.e(NATIVE_TAG, "playerError ${error.errorCodeName}: ${error.message}", error)
        releaseWakeLock()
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
    )
  }

  fun setSource(ctx: Context, src: String, title: String?, artist: String?, artworkUrl: String?) {
    ensure(ctx)
    val p = exo ?: return
    val metadata = MediaMetadata.Builder().apply {
      if (!title.isNullOrBlank()) setTitle(title)
      if (!artist.isNullOrBlank()) setArtist(artist)
      if (!artworkUrl.isNullOrBlank()) {
        runCatching { Uri.parse(artworkUrl) }.onSuccess { setArtworkUri(it) }
      }
    }.build()
    val item = MediaItem.Builder().setUri(src).setMediaMetadata(metadata).build()
    lastError = null
    p.setMediaItem(item)
    p.prepare()
  }

  fun play(ctx: Context) {
    ensure(ctx)
    val p = exo ?: return
    if (p.mediaItemCount == 0) return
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
)

/**
 * One aggregated progress notification for all on-device downloads. The actual
 * byte transfer runs in the app process, kept alive by [ShubhuDownloadService]
 * (a foreground dataSync service) while a download is active.
 */
object DownloadNotifier {
  private val notes = ConcurrentHashMap<String, DownloadNote>()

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

  private fun contentIntent(ctx: Context): PendingIntent? =
    ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
      PendingIntent.getActivity(
        ctx,
        1,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }

  fun build(ctx: Context): Notification {
    ensureChannel(ctx)
    val all = notes.values.toList()
    val active = all.filter { it.status == "running" }
    val done = all.filter { it.status == "done" }
    val failed = all.filter { it.status == "error" || it.status == "cancelled" }
    val builder = NotificationCompat.Builder(ctx, CHANNEL_DOWNLOADS)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setContentIntent(contentIntent(ctx))
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

    if (active.isNotEmpty()) {
      val total = active.sumOf { it.total }
      val loaded = active.sumOf { it.loaded }
      val pct = if (total > 0) ((loaded * 100) / total).toInt().coerceIn(0, 100) else 0
      val what = if (active.size == 1) active[0].title else "${active.size} songs"
      builder
        .setContentTitle("Downloading $what")
        .setContentText(if (total > 0) "$pct%" else "Starting…")
        .setOngoing(true)
        .setProgress(100, pct, total <= 0)
    } else if (failed.isNotEmpty() && done.isEmpty()) {
      val first = failed.first()
      builder
        .setSmallIcon(if (first.status == "cancelled") android.R.drawable.stat_sys_download else android.R.drawable.stat_notify_error)
        .setContentTitle(if (first.status == "cancelled") "Download cancelled" else "Download failed")
        .setContentText(first.error?.takeIf { it.isNotBlank() } ?: first.title)
        .setOngoing(false)
    } else if (done.isNotEmpty()) {
      builder
        .setSmallIcon(android.R.drawable.stat_sys_download_done)
        .setContentTitle(if (done.size == 1) "Download complete" else "${done.size} downloads complete")
        .setContentText(if (done.size == 1) done[0].title else "Saved in your library")
        .setOngoing(false)
    } else {
      builder
        .setContentTitle("Shubhu downloads")
        .setContentText("Preparing…")
        .setOngoing(true)
        .setProgress(100, 0, true)
    }
    return builder.build()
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
    refresh(ctx)
  }

  private fun refresh(ctx: Context) {
    try {
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.notify(NOTIF_DOWNLOADS, build(ctx))
    } catch (t: Throwable) {
      Log.w(NATIVE_TAG, "download notification failed", t)
    }
    if (notes.values.none { it.status == "running" }) {
      runCatching {
        ctx.applicationContext.stopService(Intent(ctx.applicationContext, ShubhuDownloadService::class.java))
      }
    }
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
    runCatching {
      startForeground(NOTIF_DOWNLOADS, DownloadNotifier.build(this))
    }
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    // Keep the final "Download complete" notification visible after the
    // foreground service stops.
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
  private val downloadTitles = ConcurrentHashMap<String, String>()
  private val downloadPool = Executors.newFixedThreadPool(2)
  @Volatile private var downloadWakeLock: PowerManager.WakeLock? = null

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
    ok(stateJson())
  }

  @JavascriptInterface
  fun setSource(src: String?, title: String?, artist: String?, artworkUrl: String?): String = onMain {
    val clean = src?.trim().orEmpty()
    if (clean.isEmpty()) {
      return@onMain fail("src is required")
    }
    Log.i(NATIVE_TAG, "setSource host=${runCatching { URL(clean).host }.getOrDefault("local")} title=$title")
    ShubhuPlayer.setSource(appContext, clean, title, artist, artworkUrl)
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

  // ── Stream resolution (phone IP) ─────────────────────────────────────────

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
   * On-device diagnostic (chrome://inspect): resolves a video on the phone
   * network and fetches the first bytes of the chosen audio URL so the real
   * HTTP status is visible in logcat/console.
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
        c.setRequestProperty("Accept-Encoding", "identity")
        c.setRequestProperty("Range", "bytes=0-")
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

  // ── Offline audio files (downloaded songs → ExoPlayer) ───────────────────

  /**
   * Stores a downloaded song as a real file so ExoPlayer can play it offline
   * (and in the background) without any network request. Called in chunks.
   */
  @JavascriptInterface
  fun uploadLocalAudio(trackId: String?, offset: Double, base64Chunk: String?, last: Boolean): String {
    val id = trackId?.trim().orEmpty()
    if (id.isEmpty() || id.length > 200) return fail("Invalid track id")
    val safeId = id.replace(Regex("[^A-Za-z0-9_.-]"), "_")
    return try {
      val dir = File(appContext.filesDir, "offline-audio").apply { mkdirs() }
      val file = File(dir, "$safeId.m4a")
      val bytes = Base64.decode(base64Chunk ?: "", Base64.DEFAULT)
      RandomAccessFile(file, "rw").use { raf ->
        val start = if (offset.isFinite() && offset > 0.0) offset.toLong() else 0L
        if (start == 0L) raf.setLength(0L)
        raf.seek(start)
        raf.write(bytes)
      }
      val out = JSONObject().put("ok", true).put("bytes", file.length())
      if (last) out.put("localUrl", "file://" + file.absolutePath)
      out.toString()
    } catch (t: Throwable) {
      fail(t.message ?: "Could not store local audio")
    }
  }

  // ── On-device downloads ──────────────────────────────────────────────────

  private fun safeJobId(raw: String?): String =
    raw?.trim().orEmpty().replace(Regex("[^A-Za-z0-9_.-]"), "_")

  @JavascriptInterface
  fun setDownloadTitle(jobId: String?, title: String?) {
    val id = safeJobId(jobId)
    if (id.isNotEmpty() && id.length <= 120) {
      downloadTitles[id] = title?.trim().orEmpty().ifEmpty { "Song" }
    }
  }

  @JavascriptInterface
  fun startDownload(jobId: String?, videoId: String?, quality: String?): String {
    val video = videoId?.trim().orEmpty()
    val safeId = safeJobId(jobId)
    if (safeId.isEmpty() || safeId.length > 120) return fail("Invalid download job id")
    if (video.length != 11) return fail("Invalid videoId")
    val existing = downloads[safeId]
    if (existing != null && existing.status == "running") {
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
    downloadPool.execute { runDownload(safeId, video, q, state, title) }
    return JSONObject().put("ok", true).put("status", "running").toString()
  }

  @JavascriptInterface
  fun getDownloadState(jobId: String?): String {
    val state = downloads[safeJobId(jobId)] ?: return fail("Unknown download job")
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
    val state = downloads.remove(safeJobId(jobId)) ?: return JSONObject().put("ok", true).toString()
    state.cancelled = true
    if (state.status == "running" || state.status == "done") state.status = "done"
    runCatching { state.connection?.disconnect() }
    runCatching { state.file?.delete() }
    state.file = null
    return JSONObject().put("ok", true).toString()
  }

  @JavascriptInterface
  fun cancelDownload(jobId: String?): String {
    val id = safeJobId(jobId)
    val state = downloads[id] ?: return JSONObject().put("ok", true).toString()
    state.cancelled = true
    if (state.status == "running") state.status = "cancelled"
    runCatching { state.connection?.disconnect() }
    val title = downloadTitles[id] ?: "Song"
    DownloadNotifier.update(appContext, id, title, state.loaded, state.total, "cancelled", null)
    return JSONObject().put("ok", true).toString()
  }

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
    try {
      val pick = resolveAudio(videoId, quality)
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
          finalError = state.error
          return
        }
        val length = connection.contentLengthLong
        if (length > 0) state.total = length

        var lastNotifyAt = 0L
        connection.inputStream.use { input ->
          file.outputStream().use { out ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              if (state.cancelled) {
                state.status = "cancelled"
                finalStatus = "cancelled"
                finalError = null
                return
              }
              val read = input.read(buffer)
              if (read < 0) break
              if (read == 0) continue
              out.write(buffer, 0, read)
              state.loaded += read
              val nowMs = System.currentTimeMillis()
              if (nowMs - lastNotifyAt >= 400L) {
                lastNotifyAt = nowMs
                DownloadNotifier.update(
                  appContext, safeId, title, state.loaded, state.total, "running", null,
                )
              }
            }
          }
        }

        if (state.cancelled) {
          state.status = "cancelled"
          finalStatus = "cancelled"
          finalError = null
          return
        }
        if (state.loaded < 1024L) {
          state.error = "The audio source returned an empty file."
          state.status = "error"
          finalError = state.error
          return
        }
        state.status = "done"
        finalStatus = "done"
        finalError = null
      } finally {
        runCatching { connection.disconnect() }
        state.connection = null
      }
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
      DownloadNotifier.update(
        appContext, safeId, title, state.loaded, state.total, finalStatus, finalError,
      )
      releaseDownloadWakeLockIfIdle()
    }
  }
}
