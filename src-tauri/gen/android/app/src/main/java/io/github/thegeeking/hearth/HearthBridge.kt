package io.github.thegeeking.hearth

import android.content.Context
import android.content.Intent
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Android services the Rust side calls through JNI (see `android_bridge.rs`):
 * Keystore-backed encryption for secrets, reading bundled files, and the
 * foreground service that keeps syncing while the app is in the background.
 */
object HearthBridge {
  /** The sign-in redirect the browser handed back (see MainActivity), until Rust picks it up. */
  @Volatile private var oauthUrl: String? = null

  @JvmStatic
  fun deliverOauth(url: String) {
    oauthUrl = url
  }

  /** Returns the pending sign-in redirect once, or null. */
  @JvmStatic
  fun takeOauth(): String? {
    val url = oauthUrl
    oauthUrl = null
    return url
  }

  /**
   * Whether the webview says which frame sent an IPC message. wry relies on
   * this; without it, a message from the call frame looks like the app's own.
   */
  @JvmStatic
  fun canIdentifyFrames(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)

  private const val KEY_ALIAS = "hearth-secrets"
  private const val GCM_TAG_BITS = 128
  private const val IV_LEN = 12

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }

  /** Encrypt with the hardware-backed key; the result is the IV followed by the ciphertext. */
  @JvmStatic
  fun seal(plain: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    return cipher.iv + cipher.doFinal(plain)
  }

  /** Undo [seal]. Throws if the data was changed or the key is gone. */
  @JvmStatic
  fun open(sealed: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(
      Cipher.DECRYPT_MODE, key(),
      GCMParameterSpec(GCM_TAG_BITS, sealed, 0, IV_LEN)
    )
    return cipher.doFinal(sealed, IV_LEN, sealed.size - IV_LEN)
  }

  /** A file bundled in the APK's assets, or null if there is none. */
  @JvmStatic
  fun readAsset(context: Context, path: String): ByteArray? =
    try {
      context.assets.open(path).use { it.readBytes() }
    } catch (_: java.io.IOException) {
      null
    }

  /** What push can do now, as JSON: installed UnifiedPush apps, the one chosen, our address, any failure. */
  @JvmStatic
  fun pushState(context: Context): String {
    val prefs = PushReceiver.prefs(context)
    return JSONObject()
      .put("distributors", JSONArray(UnifiedPush.getDistributors(context)))
      .put("saved", UnifiedPush.getSavedDistributor(context))
      .put("endpoint", prefs.getString("endpoint", null))
      .put("error", prefs.getString("error", null))
      .toString()
  }

  /** Sign up for push with `distributor` (or the only one installed). Returns "" or what went wrong. */
  @JvmStatic
  fun enablePush(context: Context, distributor: String?): String {
    return try {
      if (!distributor.isNullOrEmpty()) {
        UnifiedPush.saveDistributor(context, distributor)
      } else if (UnifiedPush.getSavedDistributor(context) == null) {
        val all = UnifiedPush.getDistributors(context)
        if (all.isEmpty()) return "No UnifiedPush app is installed."
        UnifiedPush.saveDistributor(context, all[0])
      }
      PushReceiver.prefs(context).edit().remove("error").apply()
      UnifiedPush.register(context)
      ""
    } catch (e: Exception) {
      e.message ?: "Could not turn push on."
    }
  }

  @JvmStatic
  fun disablePush(context: Context) {
    try {
      UnifiedPush.unregister(context)
      UnifiedPush.removeDistributor(context)
    } catch (_: Exception) {
    }
    PushReceiver.prefs(context).edit().clear().apply()
  }

  /** Keep the process (and so the Matrix sync) alive in the background. */
  @JvmStatic
  fun startSyncService(context: Context) {
    val intent = Intent(context, SyncService::class.java)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
      else context.startService(intent)
    } catch (_: Exception) {
      // Not allowed right now (app in the background): it starts next time the app opens.
    }
  }

  @JvmStatic
  fun stopSyncService(context: Context) {
    context.stopService(Intent(context, SyncService::class.java))
  }
}
