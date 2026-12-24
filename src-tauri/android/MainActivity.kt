package com.shubhu.music

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var shubhuWebView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    shubhuWebView = webView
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
