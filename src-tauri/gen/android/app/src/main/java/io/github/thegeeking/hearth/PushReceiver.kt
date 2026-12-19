package io.github.thegeeking.hearth

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Notification
import android.os.Build
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * Receives pushes from the user's UnifiedPush app. The homeserver sends only
 * ids (`event_id_only`), so the notification says there is something new
 * without naming the sender or showing the text: nothing readable passes
 * through the push gateway or this service.
 */
class PushReceiver : PushService() {
  override fun onMessage(message: PushMessage, instance: String) {
    val info = try {
      JSONObject(String(message.content, Charsets.UTF_8)).optJSONObject("notification")
    } catch (_: Exception) {
      null
    } ?: return
    val account = info.optJSONArray("devices")?.optJSONObject(0)?.optJSONObject("data")
      ?.optString("account").orEmpty()
    val unread = info.optJSONObject("counts")?.optInt("unread", 0) ?: 0

    // Without an event, this only updates the counts: something was read,
    // possibly on another device. There is nothing new to announce.
    if (info.optString("event_id").isEmpty()) {
      if (unread == 0) clear(account)
      return
    }
    // The app is on screen and already shows what is new.
    if (ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
    val roomId = info.optString("room_id")
    if (!allowed(account, roomId)) return

    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH)
      )
    }
    val open = PendingIntent.getActivity(
      this, 0, packageManager.getLaunchIntentForPackage(packageName), PendingIntent.FLAG_IMMUTABLE
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL)
    else @Suppress("DEPRECATION") Notification.Builder(this)
    val notification = builder
      .setContentTitle("Hearth")
      .setContentText(if (unread > 1) "$unread unread messages" else "New message")
      .setSmallIcon(applicationInfo.icon)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    // One notification per account and room, so a busy room doesn't pile up.
    manager.notify(account, roomId.hashCode(), notification)
  }

  /** The user's notification settings, as the app last mirrored them (see `setPushFilter`). */
  private fun allowed(account: String, roomId: String): Boolean {
    val filter = try {
      JSONObject(prefs(this).getString("filter", null) ?: return true)
    } catch (_: Exception) {
      return true
    }
    if (!filter.optBoolean("notifications", true)) return false
    // An account the app does not list is signed out: nothing of it should surface.
    val accounts = filter.optJSONObject("muted")
    if (accounts != null && account.isNotEmpty() && !accounts.has(account)) return false
    // Each muted room maps to when its mute ends (ms since the epoch).
    val until = filter.optJSONObject("muted")?.optJSONObject(account)?.optLong(roomId, 0L) ?: 0L
    return until <= System.currentTimeMillis()
  }

  /** Remove the notifications an account's earlier pushes raised. */
  private fun clear(account: String) {
    val manager = getSystemService(NotificationManager::class.java)
    for (shown in manager.activeNotifications) {
      if (shown.tag == account) manager.cancel(shown.tag, shown.id)
    }
  }

  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    prefs(this).edit().putString("endpoint", endpoint.url).remove("error").apply()
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
    prefs(this).edit().remove("endpoint").putString("error", reason.name).apply()
  }

  override fun onUnregistered(instance: String) {
    prefs(this).edit().remove("endpoint").apply()
  }

  companion object {
    private const val CHANNEL = "messages"

    fun prefs(context: android.content.Context) =
      context.getSharedPreferences("push", android.content.Context.MODE_PRIVATE)
  }
}
