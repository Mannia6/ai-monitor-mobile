package cz.aimonitor.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.floor

val NOT_AVAILABLE: String get() = tr("Not available", "Nedostupné")
const val LIMIT_STALE_MS = 30 * 60_000L

enum class Level { GOOD, WARN, BAD, NONE }

data class LimitView(val headline: String, val detail: String, val fraction: Float?, val level: Level)

/** Stejná pravidla jako desktop: nic se neodhaduje, po resetu je hodnota neznámá. */
fun limitView(window: Window?, now: Long, zone: ZoneId = ZoneId.systemDefault()): LimitView {
    if (window == null) return LimitView(NOT_AVAILABLE, "", null, Level.NONE)
    if (window.resetsAt != null && window.resetsAt <= now) return LimitView(tr("Reset", "Obnoveno"), tr("value not known yet", "hodnota zatím neznámá"), null, Level.NONE)
    val left = floor(100 - window.usedPercent).toInt().coerceIn(0, 100)
    val level = if (left >= 50) Level.GOOD else if (left >= 20) Level.WARN else Level.BAD
    val parts = mutableListOf<String>()
    window.resetsAt?.let { parts += "reset ${clock(it, now, zone)}" }
    val captured = window.capturedAt
    if (captured == null) parts += tr("age unknown", "stáří neznámé")
    else if (now - captured > LIMIT_STALE_MS) parts += tr("stale", "zastaralé") + " (${age(captured, now)})"
    return LimitView(tr("at most $left % left", "zbývá nejvýše $left %"), parts.joinToString(" · "), left / 100f, level)
}

fun clock(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    val time = Instant.ofEpochMilli(at).atZone(zone)
    val sameDay = time.toLocalDate() == Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return time.format(DateTimeFormatter.ofPattern(if (sameDay) "H:mm" else tr("d MMM H:mm", "d. M. H:mm"), textLocale()))
}

fun age(at: Long?, now: Long): String {
    if (at == null) return NOT_AVAILABLE
    val seconds = ((now - at) / 1000).coerceAtLeast(0)
    return when {
        seconds < 60 -> tr("just now", "před chvílí")
        seconds < 3600 -> tr("${seconds / 60} min ago", "před ${seconds / 60} min")
        seconds < 86_400 -> tr("${seconds / 3600} h ago", "před ${seconds / 3600} h")
        else -> tr("${seconds / 86_400} d ago", "před ${seconds / 86_400} d")
    }
}

/** Poznámka k sekci, která není čerstvá; `null`, když je v pořádku. */
fun sectionNote(section: Section<*>, now: Long, zone: ZoneId = ZoneId.systemDefault()): String? {
    val old = section.asOf != null && section.ttlSeconds > 0 && now - section.asOf > section.ttlSeconds * 3000
    if (section.status == "ok" && !old) return null
    if (section.data == null || section.asOf == null) return NOT_AVAILABLE
    val why = if (section.reason == "monitor_down") tr(" (AI MONITOR is not running on the PC)", " (AI MONITOR na PC neběží)") else ""
    return tr("As of", "Údaj z") + " ${clock(section.asOf, now, zone)}$why"
}

fun number(value: Long?): String {
    if (value == null) return NOT_AVAILABLE
    fun short(divisor: Double, unit: String) = String.format(textLocale(), "%.1f %s", value / divisor, unit)
    return when {
        value >= 1_000_000_000 -> short(1e9, tr("B", "mld."))
        value >= 1_000_000 -> short(1e6, tr("M", "mil."))
        value >= 10_000 -> short(1e3, tr("k", "tis."))
        else -> value.toString()
    }
}

fun duration(ms: Long?): String {
    if (ms == null) return NOT_AVAILABLE
    val minutes = ms / 60_000
    return if (minutes < 60) "$minutes min" else "${minutes / 60} h ${minutes % 60} min"
}

fun usd(value: Double?): String = if (value == null) NOT_AVAILABLE else String.format(textLocale(), "%.2f USD", value)

fun percent(value: Double?): String = if (value == null) NOT_AVAILABLE else "${value.toInt()} %"

fun agentName(source: String) = if (source == "codex") "Codex" else "Claude"

fun stateLabel(state: String) = when (state) {
    "running" -> tr("Working", "Pracuje")
    "waiting" -> tr("Waiting", "Čeká")
    "recent" -> tr("Recently active", "Nedávno aktivní")
    "inactive" -> tr("Inactive", "Neaktivní")
    else -> tr("Unknown", "Neznámé")
}

fun projectStatus(status: String?) = when (status) {
    "idea" -> tr("Idea", "Nápad")
    "planning" -> tr("Planning", "Příprava")
    "development" -> tr("Development", "Vývoj")
    "testing" -> tr("Testing", "Testování")
    "done" -> tr("Done", "Dokončeno")
    "paused" -> tr("Paused", "Pozastaveno")
    "archived" -> tr("Archived", "Archivováno")
    else -> null
}
