package io.github.thegeeking.hearth

import android.content.Intent
import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    handleSignInRedirect(intent)

    // Keep the web page clear of the status bar and gesture bar, and shrink it
    // when the keyboard opens so the message box stays visible.
    val content = findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onResume() {
    super.onResume()
    HearthBridge.setActivity(this)
  }

  override fun onDestroy() {
    HearthBridge.setActivity(null)
    super.onDestroy()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleSignInRedirect(intent)
  }

  // The browser sends the user back with io.github.thegeeking.hearth:/oauth?code=...
  private fun handleSignInRedirect(intent: Intent?) {
    val data = intent?.data ?: return
    if (data.scheme == "io.github.thegeeking.hearth") {
      HearthBridge.deliverOauth(data.toString())
    }
  }
}
