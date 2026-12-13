package cz.aimonitor.mobile

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.util.Locale
import java.net.InetAddress
import java.net.ServerSocket
import java.time.ZoneId
import kotlin.concurrent.thread

private val PRAGUE: ZoneId = ZoneId.of("Europe/Prague")
fun sample(): String = requireNotNull(LogicTest::class.java.getResource("/snapshot.json")).readText()

class MemoryStore(var pairingValue: Pairing? = null, var cache: Cached? = null) : Store {
    override fun pairing() = pairingValue
    override fun savePairing(value: Pairing) { pairingValue = value }
    override fun cached() = cache
    override fun saveCache(value: Cached) { cache = value }
    override fun clear() { pairingValue = null; cache = null }
}

class LogicTest {
    private val now = 1_800_000_000_000L
    private val original = Locale.getDefault()

    @Before fun czech() = Locale.setDefault(Locale.forLanguageTag("cs-CZ"))
    @After fun restore() = Locale.setDefault(original)

    @Test fun `english is the default for other languages`() {
        Locale.setDefault(Locale.GERMANY)
        assertEquals("at most 69 % left", limitView(Window(30.4, now + 3_600_000, now - 60_000), now, PRAGUE).headline)
        assertEquals("Not available", number(null))
        assertEquals("1.5 M", number(1_500_000))
        assertEquals("5 min ago", age(now - 300_000, now))
        assertEquals(listOf("Overview", "Projects", "Usage", "System"), TABS)
    }

    @Test fun `vzorek brany se precte cely`() {
        val s = Snapshot.parse(sample())
        assertEquals(1, s.schema)
        assertNotNull(s.limits.data?.codexFive)
        assertEquals(listOf("codex", "claude"), s.agents.data?.map { it.source })
        assertNotNull(s.usage.data?.today?.tokens)
        assertTrue(s.projects.data!!.items.isNotEmpty())
        assertNotNull(s.system.data?.cpuPercent)
    }

    @Test fun `chybejici hodnoty nejsou nuly`() {
        val s = Snapshot.parse("""{"schema":1,"gateway":{},"sections":{"limits":{"status":"unavailable","asOf":null,"data":null},
            "usage":{"status":"ok","data":{"today":{"estimatedUsd":null},"daily":[]}}}}""")
        assertNull(s.limits.data)
        assertNull(s.usage.data?.today?.tokens)
        assertNull(s.usage.data?.today?.usd)
        assertNull(s.projects.data)
        assertEquals(NOT_AVAILABLE, number(s.usage.data?.today?.tokens))
    }

    @Test fun `limit zaokrouhluje dolu, po resetu je neznamy a po 30 minutach zastaraly`() {
        val view = limitView(Window(30.4, now + 3_600_000, now - 60_000), now, PRAGUE)
        assertEquals("zbývá nejvýše 69 %", view.headline)
        assertEquals(Level.GOOD, view.level)
        assertEquals(Level.WARN, limitView(Window(80.0, null, now), now).level)
        assertEquals(Level.BAD, limitView(Window(100.0, null, now), now).level)
        assertEquals("Obnoveno", limitView(Window(97.0, now - 1, now), now).headline)
        assertNull(limitView(Window(97.0, now - 1, now), now).fraction)
        assertTrue("zastaralé" in limitView(Window(10.0, now + 1000, now - LIMIT_STALE_MS - 1), now).detail)
        assertEquals(NOT_AVAILABLE, limitView(null, now).headline)
    }

    @Test fun `stara sekce ukaze cas udaje`() {
        assertNull(sectionNote(Section("ok", now - 10_000, 60, null, 1), now))
        assertTrue(sectionNote(Section("stale", now - 10_000, 60, null, 1), now)!!.startsWith("Údaj z "))
        assertTrue(sectionNote(Section("ok", now - 600_000, 60, null, 1), now)!!.startsWith("Údaj z "))
        assertEquals(NOT_AVAILABLE, sectionNote(Section<Int>("unavailable", null, 60, null, null), now))
    }

    @Test fun `zamek po spusteni a po peti minutach mimo aplikaci`() {
        var time = 1_000L
        val lock = AppLock { time }
        assertTrue(lock.locked)
        lock.left()
        lock.returned(paired = true, deviceSecure = true)
        assertTrue("odchod ze zamcene aplikace ji neodemkne", lock.locked)
        lock.unlocked()
        lock.left()
        time += LOCK_AFTER_MS - 1
        lock.returned(paired = true, deviceSecure = true)
        assertTrue(!lock.locked)
        lock.left()
        time += LOCK_AFTER_MS
        lock.returned(paired = true, deviceSecure = true)
        assertTrue(lock.locked)
    }

    @Test fun `bez zamku telefonu se sparovana aplikace zamkne hned`() {
        var time = 0L
        val lock = AppLock { time }
        lock.unlocked()
        lock.left()
        time += 60_000
        lock.returned(paired = true, deviceSecure = false)
        assertTrue(lock.locked)
        lock.returned(paired = false, deviceSecure = false)
        assertTrue(!lock.locked)
    }

    @Test fun `adresa jen https a token bez predpony`() {
        assertEquals("https://pc.example.ts.net", normalizeAddress(" pc.example.ts.net/v1/snapshot "))
        assertNull(normalizeAddress("http://pc.example.ts.net"))
        assertNull(normalizeAddress("https://user@pc.example.ts.net"))
        assertEquals("amm1_abcdefghijklmnop", normalizeToken("Authorization: Bearer amm1_abcdefghijklmnop\n"))
        assertNull(normalizeToken("kratky"))
        assertNull(normalizeToken("dva tokeny vedle sebe 123456"))
    }

    private fun monitor(store: Store, replies: MutableList<Reply>, seen: MutableList<String?> = mutableListOf()) =
        Monitor(store, { _, _, etag -> seen += etag; replies.removeAt(0) }, { now }, Dispatchers.Unconfined)

    @Test fun `obnova uklada stav, pouziva ETag a pri vypadku drzi posledni data`() = runBlocking {
        val store = MemoryStore(Pairing("https://pc", "t".repeat(20)))
        val seen = mutableListOf<String?>()
        val replies = mutableListOf(
            Reply.Fresh(sample(), "\"a\""), Reply.Unchanged, Reply.Failed("PC nedostupné"), Reply.Failed("PC nedostupné"), Reply.Limited(120),
        )
        val m = monitor(store, replies, seen)
        assertEquals(REFRESH_MS, m.refreshOnce())
        assertEquals(REFRESH_MS, m.refreshOnce())
        assertEquals(REFRESH_MS, m.refreshOnce())
        assertEquals(2 * REFRESH_MS, m.refreshOnce())
        assertEquals("PC nedostupné", m.state.value.problem)
        assertNotNull(m.state.value.snapshot)
        assertEquals(120_000L, m.refreshOnce())
        assertEquals(listOf(null, "\"a\"", "\"a\"", "\"a\"", "\"a\""), seen)
        // Po restartu aplikace je poslední stav k dispozici hned.
        assertNotNull(Monitor(store, { _, _, _ -> Reply.Unchanged }).state.value.snapshot)
    }

    @Test fun `odmitnuty token zastavi dotazy`() = runBlocking {
        val seen = mutableListOf<String?>()
        val m = monitor(MemoryStore(Pairing("https://pc", "t".repeat(20))), mutableListOf(Reply.Rejected(401)), seen)
        assertNull(m.refreshOnce())
        assertNull(m.refreshOnce())
        assertEquals(1, seen.size)
        assertTrue(m.state.value.rejected)
    }

    @Test fun `novejsi schema neprepise ulozena data a odparovani vse smaze`() = runBlocking {
        val store = MemoryStore(Pairing("https://pc", "t".repeat(20)))
        val newer = sample().replaceFirst(Regex("\"schema\": ?1"), "\"schema\": 2")
        val m = monitor(store, mutableListOf(Reply.Fresh(sample(), "a"), Reply.Fresh(newer, "b")))
        m.refreshOnce()
        m.refreshOnce()
        assertEquals("a", store.cache?.etag)
        assertTrue("Aktualizujte" in m.state.value.problem!!)
        m.unpair()
        assertNull(store.pairingValue)
        assertNull(store.cache)
    }

    @Test fun `dotaz posila token, respektuje kody a nenasleduje presmerovani`() {
        fun serve(response: String, request: StringBuilder = StringBuilder()): Reply {
            ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
                val worker = thread {
                    server.accept().use { socket ->
                        val reader = socket.getInputStream().bufferedReader()
                        while (true) { val line = reader.readLine(); if (line.isNullOrEmpty()) break; request.appendLine(line) }
                        socket.getOutputStream().apply { write(response.toByteArray()); flush() }
                    }
                }
                val reply = fetchSnapshot("http://127.0.0.1:${server.localPort}", "tajny-token-123456", "\"e\"")
                worker.join(5000)
                return reply
            }
        }
        fun head(status: String, extra: String = "") = "HTTP/1.1 $status\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n"
        val request = StringBuilder()
        assertEquals(Reply.Unchanged, serve(head("304 Not Modified"), request))
        assertTrue("GET /v1/snapshot" in request && "Authorization: Bearer tajny-token-123456" in request && "If-None-Match: \"e\"" in request)
        assertEquals(Reply.Fresh("{}", "x"), serve("HTTP/1.1 200 OK\r\nETag: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"))
        assertEquals(Reply.Rejected(403), serve(head("403 Forbidden")))
        assertEquals(Reply.Limited(42), serve(head("429 Too Many Requests", "Retry-After: 42\r\n")))
        assertEquals(Reply.Failed("Brána odpověděla kódem 302"), serve(head("302 Found", "Location: http://jinam.invalid/\r\n")))
    }
}
