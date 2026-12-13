package cz.aimonitor.mobile

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

sealed interface Reply {
    data class Fresh(val body: String, val etag: String?) : Reply
    data object Unchanged : Reply
    /** Token odmítnut: dál se neptat, dokud uživatel nespáruje znovu. */
    data class Rejected(val code: Int) : Reply
    data class Limited(val retryAfterSeconds: Long) : Reply
    data class Failed(val message: String) : Reply
}

private const val MAX_BODY = 2 * 1024 * 1024

/** Přijímá jen HTTPS adresu; vrací ji bez cesty, nebo `null`. */
fun normalizeAddress(input: String): String? {
    val text = input.trim().let { if ("://" in it) it else "https://$it" }
    val uri = runCatching { URI(text) }.getOrNull() ?: return null
    val host = uri.host ?: return null
    if (!uri.scheme.equals("https", true) || uri.userInfo != null) return null
    return "https://$host" + if (uri.port == -1) "" else ":${uri.port}"
}

fun normalizeToken(input: String): String? =
    input.trim().removePrefix("Authorization:").trim().removePrefix("Bearer ").trim()
        .takeIf { it.length in 16..200 && it.all { c -> c.code in 33..126 } }

/** Jediný dotaz aplikace: GET /v1/snapshot. Přesměrování se nenásledují, token by odešel jinam. */
fun fetchSnapshot(address: String, token: String, etag: String?): Reply {
    var connection: HttpURLConnection? = null
    return try {
        connection = URL("$address/v1/snapshot").openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 20_000
        connection.setRequestProperty("Authorization", "Bearer $token")
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("X-Client-Schema", Snapshot.SUPPORTED_SCHEMA.toString())
        if (etag != null) connection.setRequestProperty("If-None-Match", etag)
        when (val code = connection.responseCode) {
            200 -> connection.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    out.write(buffer, 0, read)
                    if (out.size() > MAX_BODY) throw IOException(tr("The response is too large", "Odpověď je příliš velká"))
                }
                Reply.Fresh(out.toString("UTF-8"), connection.getHeaderField("ETag"))
            }
            304 -> Reply.Unchanged
            401, 403 -> Reply.Rejected(code)
            429 -> Reply.Limited(connection.getHeaderField("Retry-After")?.toLongOrNull() ?: 60)
            else -> Reply.Failed(tr("The gateway answered with code $code", "Brána odpověděla kódem $code"))
        }
    } catch (error: IOException) {
        Reply.Failed(tr("PC unreachable", "PC nedostupné"))
    } finally {
        connection?.disconnect()
    }
}
