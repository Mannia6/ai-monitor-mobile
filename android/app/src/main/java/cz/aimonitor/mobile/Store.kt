package cz.aimonitor.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class Pairing(val address: String, val token: String)
data class Cached(val body: String, val etag: String?, val contactAt: Long)

interface Store {
    fun pairing(): Pairing?
    fun savePairing(value: Pairing)
    fun cached(): Cached?
    fun saveCache(value: Cached)
    fun clear()
}

/** Token i poslední stav šifrované klíčem z Android Keystore, mimo zálohy zařízení. */
class SecureStore(context: Context) : Store {
    private val pairingFile = File(context.noBackupFilesDir, "pairing.bin")
    private val cacheFile = File(context.noBackupFilesDir, "snapshot.bin")

    override fun pairing(): Pairing? = read(pairingFile)?.let { Pairing(it.getString("address"), it.getString("token")) }

    override fun savePairing(value: Pairing) =
        write(pairingFile, JSONObject().put("address", value.address).put("token", value.token))

    override fun cached(): Cached? = read(cacheFile)?.let {
        Cached(it.getString("body"), if (it.isNull("etag")) null else it.getString("etag"), it.getLong("contactAt"))
    }

    override fun saveCache(value: Cached) =
        write(cacheFile, JSONObject().put("body", value.body).put("etag", value.etag ?: JSONObject.NULL).put("contactAt", value.contactAt))

    override fun clear() {
        pairingFile.delete()
        cacheFile.delete()
    }

    private fun key(): SecretKey {
        val keystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keystore.getKey(ALIAS, null) as SecretKey?)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    // Soubor: 12 bajtů IV a šifrovaný JSON. Nečitelný soubor se chová jako chybějící.
    private fun read(file: File): JSONObject? = runCatching {
        val bytes = file.readBytes()
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV))
        JSONObject(String(cipher.doFinal(bytes, IV, bytes.size - IV), Charsets.UTF_8))
    }.getOrNull()

    private fun write(file: File, value: JSONObject) {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val temporary = File(file.path + ".tmp")
        temporary.writeBytes(cipher.iv + cipher.doFinal(value.toString().toByteArray(Charsets.UTF_8)))
        if (!temporary.renameTo(file)) temporary.delete()
    }

    private companion object {
        const val ALIAS = "ai-monitor-mobile"
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val IV = 12
    }
}
