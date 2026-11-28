package io.mozia.examples.tasks

import android.annotation.SuppressLint
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Keeps the app user's session token across restarts, encrypted with an AES-256-GCM key that
 * lives in the Android Keystore (API 23+). Only the ciphertext and its IV are written to the
 * app's private preferences; the raw token and the key never are. The token is never logged.
 *
 * If the key is gone or the ciphertext cannot be decrypted (for example after a restore from
 * another device), [read] clears the entry and returns null: the user simply logs in again.
 */
// commit() rather than apply(): the session must be on disk before the app moves on, so that a
// logout that clears it cannot be undone by a crash a moment later.
@SuppressLint("ApplySharedPref")
class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun save(token: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit().putString(ENTRY, encode(cipher.iv) + ":" + encode(sealed)).commit()
    }

    fun read(): String? {
        val stored = prefs.getString(ENTRY, null) ?: return null
        return try {
            val (iv, sealed) = stored.split(":", limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
            String(cipher.doFinal(sealed), Charsets.UTF_8)
        } catch (_: GeneralSecurityException) {
            clear(); null
        } catch (_: IllegalArgumentException) {
            clear(); null
        } catch (_: IndexOutOfBoundsException) {
            clear(); null
        }
    }

    fun clear() {
        prefs.edit().remove(ENTRY).commit()
    }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "mozia_tasks_session_key"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val TAG_BITS = 128
        const val PREFS = "mozia_tasks_session"
        const val ENTRY = "session"
    }
}
