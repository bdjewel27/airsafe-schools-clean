package com.airsafe.schools.data.local.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.airsafe.schools.data.local.AirSafeLocalDataSource
import com.airsafe.schools.data.model.UserSession
import com.airsafe.schools.util.AppLog
import com.google.gson.JsonParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface TokenCipher {
    fun encrypt(plaintext: String): String

    fun decrypt(ciphertext: String): String?

    fun isEncryptedPayload(value: String?): Boolean
}

object AesGcmCodec {
    const val CIPHER_PREFIX = "enc:v1:"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_IV_LENGTH_BYTES = 12
    private const val GCM_TAG_LENGTH_BITS = 128

    fun isEncryptedPayload(value: String?): Boolean {
        return !value.isNullOrBlank() && value.startsWith(CIPHER_PREFIX)
    }

    fun encryptWithKey(
        secretKey: SecretKey,
        plaintext: String,
    ): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey)
        val iv = cipher.iv
        require(iv != null && iv.size == GCM_IV_LENGTH_BYTES) {
            "Expected $GCM_IV_LENGTH_BYTES-byte GCM IV"
        }
        val encryptedBytes = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + encryptedBytes.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(encryptedBytes, 0, combined, iv.size, encryptedBytes.size)
        return CIPHER_PREFIX + Base64.getEncoder().encodeToString(combined)
    }

    fun decryptWithKey(
        secretKey: SecretKey,
        ciphertext: String,
    ): String? {
        if (!isEncryptedPayload(ciphertext)) {
            return null
        }
        return try {
            val encodedPayload = ciphertext.removePrefix(CIPHER_PREFIX)
            val combined = Base64.getDecoder().decode(encodedPayload)
            if (combined.size <= GCM_IV_LENGTH_BYTES) {
                return null
            }
            val iv = combined.copyOfRange(0, GCM_IV_LENGTH_BYTES)
            val encryptedBytes = combined.copyOfRange(GCM_IV_LENGTH_BYTES, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
            String(cipher.doFinal(encryptedBytes), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }
}

class AndroidKeystoreTokenCipher(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : TokenCipher {
    companion object {
        private const val TAG = "KeystoreCipher"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val DEFAULT_KEY_ALIAS = "airsafe_auth_token_aes256_gcm"
        private const val KEY_SIZE_BITS = 256
    }

    override fun isEncryptedPayload(value: String?): Boolean {
        return AesGcmCodec.isEncryptedPayload(value)
    }

    override fun encrypt(plaintext: String): String {
        return try {
            val key = getOrCreateSecretKey()
            AesGcmCodec.encryptWithKey(key, plaintext)
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to encrypt auth token via Android Keystore: ${e.javaClass.simpleName}", e)
            throw SecurityException("Android Keystore encryption failed", e)
        }
    }

    override fun decrypt(ciphertext: String): String? {
        if (!isEncryptedPayload(ciphertext)) {
            return null
        }
        return try {
            val key = getExistingSecretKey() ?: return null
            AesGcmCodec.decryptWithKey(key, ciphertext)
        } catch (e: Exception) {
            AppLog.w(TAG, "Failed to decrypt auth token via Android Keystore: ${e.javaClass.simpleName}")
            null
        }
    }

    @Synchronized
    private fun getExistingSecretKey(): SecretKey? {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return (keyStore.getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry)?.secretKey
    }

    @Synchronized
    private fun getOrCreateSecretKey(): SecretKey {
        getExistingSecretKey()?.let { return it }
        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec =
            KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_SIZE_BITS)
                .setRandomizedEncryptionRequired(true)
                .build()
        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }
}

interface EncryptedTokenStore {
    suspend fun saveToken(
        email: String,
        plaintextToken: String,
    )

    suspend fun getToken(email: String): String?

    suspend fun clearToken(email: String)

    suspend fun clearAllTokens()

    suspend fun hasToken(email: String): Boolean
}

interface SecureKeyValueBacking {
    fun putString(
        key: String,
        value: String,
    )

    fun getString(key: String): String?

    fun remove(key: String)

    fun clearAll()
}

class SharedPrefsSecureBacking(
    context: Context,
    prefsName: String = DEFAULT_PREFS_NAME,
) : SecureKeyValueBacking {
    companion object {
        const val DEFAULT_PREFS_NAME = "airsafe_encrypted_token_store"
    }

    private val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)

    override fun putString(
        key: String,
        value: String,
    ) {
        prefs.edit().putString(key, value).commit()
    }

    override fun getString(key: String): String? {
        return prefs.getString(key, null)
    }

    override fun remove(key: String) {
        prefs.edit().remove(key).commit()
    }

    override fun clearAll() {
        prefs.edit().clear().commit()
    }
}

class KeystoreEncryptedTokenStore(
    private val backing: SecureKeyValueBacking,
    private val cipher: TokenCipher,
) : EncryptedTokenStore {
    constructor(
        context: Context,
        cipher: TokenCipher = AndroidKeystoreTokenCipher(),
    ) : this(
        backing = SharedPrefsSecureBacking(context),
        cipher = cipher,
    )

    companion object {
        private const val TAG = "EncryptedTokenStore"
    }

    private fun tokenKey(email: String): String {
        val normalized = email.trim().lowercase()
        val digest = MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { byte -> "%02x".format(byte) }
        return "enc_tok_$hex"
    }

    override suspend fun saveToken(
        email: String,
        plaintextToken: String,
    ) {
        withContext(Dispatchers.IO) {
            val normalized = email.trim().lowercase()
            if (normalized.isBlank() || plaintextToken.isBlank()) {
                clearToken(normalized)
                return@withContext
            }
            val encryptedPayload = cipher.encrypt(plaintextToken)
            check(cipher.isEncryptedPayload(encryptedPayload)) {
                "TokenCipher must produce encrypted payload"
            }
            backing.putString(tokenKey(normalized), encryptedPayload)
        }
    }

    override suspend fun getToken(email: String): String? {
        return withContext(Dispatchers.IO) {
            val normalized = email.trim().lowercase()
            if (normalized.isBlank()) {
                return@withContext null
            }
            val key = tokenKey(normalized)
            val stored = backing.getString(key) ?: return@withContext null
            if (!cipher.isEncryptedPayload(stored)) {
                AppLog.w(TAG, "Scrubbing non-encrypted token entry (fail-closed).")
                backing.remove(key)
                return@withContext null
            }
            val decrypted = cipher.decrypt(stored)
            if (decrypted.isNullOrBlank()) {
                AppLog.w(TAG, "Token decryption failed or corrupted; clearing entry.")
                backing.remove(key)
                return@withContext null
            }
            decrypted
        }
    }

    override suspend fun clearToken(email: String) {
        withContext(Dispatchers.IO) {
            val normalized = email.trim().lowercase()
            if (normalized.isNotBlank()) {
                backing.remove(tokenKey(normalized))
            }
        }
    }

    override suspend fun clearAllTokens() {
        withContext(Dispatchers.IO) {
            backing.clearAll()
        }
    }

    override suspend fun hasToken(email: String): Boolean {
        return withContext(Dispatchers.IO) {
            val normalized = email.trim().lowercase()
            if (normalized.isBlank()) {
                return@withContext false
            }
            cipher.isEncryptedPayload(backing.getString(tokenKey(normalized)))
        }
    }
}

object JwtTokenInspector {
    fun extractExpirationEpochSeconds(token: String?): Long? {
        if (token.isNullOrBlank()) return null
        val parts = token.trim().split('.')
        if (parts.size != 3) return null
        return try {
            val payloadJson = String(Base64.getUrlDecoder().decode(parts[1]), Charsets.UTF_8)
            val obj = JsonParser.parseString(payloadJson).asJsonObject
            val expElem = obj.get("exp") ?: return null
            if (expElem.isJsonNull || !expElem.isJsonPrimitive || !expElem.asJsonPrimitive.isNumber) {
                null
            } else {
                expElem.asLong
            }
        } catch (_: Exception) {
            null
        }
    }

    fun isTokenExpired(
        token: String?,
        nowEpochSeconds: Long = System.currentTimeMillis() / 1000L,
        skewSeconds: Long = 30L,
    ): Boolean {
        val exp = extractExpirationEpochSeconds(token) ?: return true
        return nowEpochSeconds >= (exp - skewSeconds)
    }
}

sealed class SessionRestoreOutcome {
    data class Restored(val session: UserSession) : SessionRestoreOutcome()

    data object Expired : SessionRestoreOutcome()

    data object Empty : SessionRestoreOutcome()
}

object SessionRestorationHelper {
    suspend fun restoreSession(
        localDataSource: AirSafeLocalDataSource,
        nowEpochSeconds: Long = System.currentTimeMillis() / 1000L,
    ): SessionRestoreOutcome {
        val session = localDataSource.getActiveUserSession() ?: return SessionRestoreOutcome.Empty
        val token = session.token?.takeIf { it.isNotBlank() }
        if (token == null) {
            localDataSource.clearUserSessions()
            return SessionRestoreOutcome.Empty
        }
        if (JwtTokenInspector.isTokenExpired(token, nowEpochSeconds)) {
            localDataSource.clearUserSessions()
            return SessionRestoreOutcome.Expired
        }
        return SessionRestoreOutcome.Restored(session)
    }
}
