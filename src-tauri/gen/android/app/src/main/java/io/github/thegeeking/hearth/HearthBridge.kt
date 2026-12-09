package io.github.thegeeking.hearth

import android.content.Context
import android.content.Intent
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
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
