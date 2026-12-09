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
    // The app is on screen and already shows what is new.
    if (ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return

    val info = try {
      JSONObject(String(message.content, Charsets.UTF_8)).optJSONObject("notification")
    } catch (_: Exception) {
      null
    }
    val roomId = info?.optString("room_id").orEmpty()
    val unread = info?.optJSONObject("counts")?.optInt("unread", 0) ?: 0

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
    // One notification per room, so a busy room doesn't pile up.
    manager.notify(roomId.hashCode(), notification)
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
