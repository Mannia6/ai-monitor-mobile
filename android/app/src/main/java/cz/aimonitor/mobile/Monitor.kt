package cz.aimonitor.mobile

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

const val REFRESH_MS = 30_000L
private const val MAX_BACKOFF_MS = 5 * 60_000L

data class UiState(
    val paired: Boolean = false,
    val address: String = "",
    val snapshot: Snapshot? = null,
    val contactAt: Long? = null,
    val loading: Boolean = false,
    val problem: String? = null,
    val rejected: Boolean = false,
)

/** Stav aplikace a smyčka obnovy. Ptá se jen po dobu, kdy běží [poll], tedy na popředí. */
class Monitor(
    private val store: Store,
    private val fetch: (String, String, String?) -> Reply = ::fetchSnapshot,
    private val clock: () -> Long = System::currentTimeMillis,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val mutable = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = mutable
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var pairing: Pairing? = null
    private var cached: Cached? = null
    private var failures = 0

    init {
        pairing = store.pairing()
        cached = if (pairing == null) null else store.cached()
        mutable.value = UiState(
            paired = pairing != null,
            address = pairing?.address.orEmpty(),
            snapshot = cached?.let { runCatching { Snapshot.parse(it.body) }.getOrNull() },
            contactAt = cached?.contactAt,
        )
    }

    fun pair(address: String, token: String): String? {
        val url = normalizeAddress(address) ?: return tr("Enter an address starting with https://", "Zadejte adresu začínající https://")
        val secret = normalizeToken(token) ?: return tr("The token does not look right", "Token nevypadá správně")
        val value = Pairing(url, secret)
        store.clear()
        store.savePairing(value)
        pairing = value
        cached = null
        failures = 0
        mutable.value = UiState(paired = true, address = url)
        refresh()
        return null
    }

    fun unpair() {
        store.clear()
        pairing = null
        cached = null
        mutable.value = UiState()
    }

    fun refresh() {
        wake.trySend(Unit)
    }

    suspend fun poll() {
        while (true) {
            val wait = refreshOnce()
            // Bez spárování nebo po odmítnutí se čeká jen na zásah uživatele.
            if (wait == null) wake.receive() else withTimeoutOrNull(wait) { wake.receive() }
        }
    }

    /** Jeden dotaz; vrací čekání do dalšího, `null` = neptat se. */
    suspend fun refreshOnce(): Long? {
        val current = pairing ?: return null
        if (mutable.value.rejected) return null
        mutable.update { it.copy(loading = true) }
        val reply = withContext(io) { fetch(current.address, current.token, cached?.etag) }
        // Mezitím odpárováno nebo spárováno jinak: odpověď už nikomu nepatří.
        if (pairing !== current) return 0
        val now = clock()
        var wait: Long? = REFRESH_MS
        when (reply) {
            is Reply.Fresh -> accept(reply, now)
            Reply.Unchanged -> {
                failures = 0
                cached = cached?.copy(contactAt = now)
                mutable.update { it.copy(contactAt = now, problem = null) }
            }
            is Reply.Rejected -> {
                wait = null
                val why = if (reply.code == 403) tr("The gateway does not allow this device or account.", "Toto zařízení nebo účet brána nepovoluje.") else tr("The token is not valid.", "Token neplatí.")
                mutable.update { it.copy(rejected = true, problem = tr("Pairing is no longer valid. $why", "Spárování neplatné. $why")) }
            }
            is Reply.Limited -> {
                wait = maxOf(REFRESH_MS, reply.retryAfterSeconds * 1000)
                mutable.update { it.copy(problem = tr("The gateway is temporarily limiting requests.", "Brána dočasně omezila dotazy.")) }
            }
            is Reply.Failed -> {
                failures += 1
                wait = minOf(MAX_BACKOFF_MS, REFRESH_MS shl minOf(failures - 1, 4))
                mutable.update { it.copy(problem = reply.message) }
            }
        }
        mutable.update { it.copy(loading = false) }
        return wait
    }

    private fun accept(reply: Reply.Fresh, now: Long) {
        val snapshot = runCatching { Snapshot.parse(reply.body) }.getOrNull()
        when {
            snapshot == null -> mutable.update { it.copy(problem = tr("Cannot read the gateway response.", "Odpovědi brány nerozumím.")) }
            snapshot.schema > Snapshot.SUPPORTED_SCHEMA ->
                mutable.update { it.copy(problem = tr("The gateway uses a newer data format. Update the app.", "Brána má novější formát dat. Aktualizujte aplikaci.")) }
            else -> {
                failures = 0
                val value = Cached(reply.body, reply.etag, now)
                cached = value
                runCatching { store.saveCache(value) }
                mutable.update { it.copy(snapshot = snapshot, contactAt = now, problem = null) }
            }
        }
    }
}
