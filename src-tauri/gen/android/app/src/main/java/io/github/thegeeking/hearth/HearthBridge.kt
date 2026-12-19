package io.github.thegeeking.hearth

import androidx.core.content.ContextCompat
import androidx.core.app.ActivityCompat
import android.media.MediaScannerConnection
import android.content.pm.PackageManager
import android.app.Activity
import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush
import java.io.File
import java.security.KeyStore
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Android services the Rust side calls through JNI (see `android_bridge.rs`):
 * Keystore-backed encryption for secrets, reading bundled files, saving and
 * opening attachments, and the foreground service that keeps syncing while the
 * app is in the background.
 */
object HearthBridge {
  /**
   * The screen in front, for what only an Activity can do (the storage prompt).
   * The context Rust holds is the application's, which can't show one.
   */
  @Volatile private var screen: java.lang.ref.WeakReference<Activity>? = null

  @JvmStatic
  fun setActivity(activity: Activity?) {
    screen = activity?.let { java.lang.ref.WeakReference(it) }
  }

  /** The sign-in redirect the browser handed back (see MainActivity), until Rust picks it up. */
  private val oauthUrl = AtomicReference<String?>(null)

  @JvmStatic
  fun deliverOauth(url: String) {
    oauthUrl.set(url)
  }

  /** Returns the pending sign-in redirect once, or null. Reading and clearing are one step. */
  @JvmStatic
  fun takeOauth(): String? = oauthUrl.getAndSet(null)

  /**
   * Whether the webview says which frame sent an IPC message. wry relies on
   * this; without it, a message from the call frame looks like the app's own.
   */
  @JvmStatic
  fun canIdentifyFrames(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)

  /** Starts the answer of [saveToDownloads] when the file was saved; the rest is where. */
  private const val SAVED = "saved:"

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

  private fun mimeType(name: String): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
      ?: "application/octet-stream"

  /**
   * Put a file in the phone's Downloads folder, where the Files app shows it.
   * The system renames it if the name is taken. Returns [SAVED] followed by the
   * path it ended up at, or what went wrong.
   */
  @JvmStatic
  fun saveToDownloads(context: Context, name: String, bytes: ByteArray): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return saveWithPermission(context, name, bytes)
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.Downloads.DISPLAY_NAME, name)
      put(MediaStore.Downloads.MIME_TYPE, mimeType(name))
      put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
      // Hidden from other apps until it is complete.
      put(MediaStore.Downloads.IS_PENDING, 1)
    }
    var saved = name
    return try {
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: return "Could not create the file in Downloads."
      try {
        resolver.openOutputStream(uri)!!.use { it.write(bytes) }
        resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        saved = resolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use {
          if (it.moveToFirst()) it.getString(0) else null
        } ?: name
      } catch (e: Exception) {
        resolver.delete(uri, null, null)
        throw e
      }
      // There is no file explorer to open on the file, so say where it went.
      Handler(Looper.getMainLooper()).post {
        Toast.makeText(context, "Saved to Downloads", Toast.LENGTH_SHORT).show()
      }
      "$SAVED${Environment.DIRECTORY_DOWNLOADS}/$saved"
    } catch (e: Exception) {
      e.message ?: "Could not save the file."
    }
  }

  /** Android 7 to 9: write into the shared folder, once the user has allowed it. */
  @Suppress("DEPRECATION")
  private fun saveWithPermission(context: Context, name: String, bytes: ByteArray): String {
    val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
    if (ContextCompat.checkSelfPermission(context, permission) != PackageManager.PERMISSION_GRANTED) {
      val activity = (context as? Activity) ?: screen?.get() ?: return "Allow Hearth to use storage in the phone's settings."
      activity.runOnUiThread { ActivityCompat.requestPermissions(activity, arrayOf(permission), 0) }
      return "Allow access to storage, then save again."
    }
    return try {
      val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
      dir.mkdirs()
      // Never replace a file that is already there.
      var file = File(dir, name)
      var n = 1
      while (!file.createNewFile()) {
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        file = File(dir, "${name.substring(0, dot)} ($n)${name.substring(dot)}")
        n++
      }
      file.writeBytes(bytes)
      MediaScannerConnection.scanFile(context, arrayOf(file.path), null, null)
      Handler(Looper.getMainLooper()).post {
        Toast.makeText(context, "Saved to Downloads", Toast.LENGTH_SHORT).show()
      }
      "$SAVED${Environment.DIRECTORY_DOWNLOADS}/${file.name}"
    } catch (e: Exception) {
      e.message ?: "Could not save the file."
    }
  }

  /**
   * Show a file of ours in another app. That app can't read our folders, so it
   * gets a one-off grant through the FileProvider. Returns "" or what went wrong.
   */
  @JvmStatic
  fun viewFile(context: Context, path: String): String {
    return try {
      val file = File(path)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, mimeType(file.name))
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      ""
    } catch (_: android.content.ActivityNotFoundException) {
      "No app on this phone can open this file."
    } catch (e: Exception) {
      e.message ?: "Could not open the file."
    }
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

  /**
   * Which pushes may raise a notification, as JSON from the settings:
   * `{"notifications": bool, "muted": {"<account>": ["<room id>", ...]}}`.
   * The receiver can't ask the Rust side, which may not be running.
   */
  @JvmStatic
  fun setPushFilter(context: Context, filter: String) {
    PushReceiver.prefs(context).edit().putString("filter", filter).apply()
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
