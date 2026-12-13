package cz.aimonitor.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/** Data brány podle snapshot.v1.schema.json. `null` znamená „nedostupné“, nikdy nulu. */
data class Section<T>(val status: String, val asOf: Long?, val ttlSeconds: Long, val reason: String?, val data: T?)

data class Window(val usedPercent: Double, val resetsAt: Long?, val capturedAt: Long?)
data class Limits(val codexFive: Window?, val codexWeek: Window?, val claudeFive: Window?, val claudeWeek: Window?)
data class SourceState(val source: String, val state: String, val running: Int, val waiting: Int, val lastActivityAt: Long?)
data class Activity(val tokPerSec: Double?, val generating: Int, val tools: Int)
data class Period(val tokens: Long?, val codex: Long?, val claude: Long?, val sessions: Long?, val prompts: Long?, val toolCalls: Long?, val usd: Double?)
data class Day(val date: String, val value: Long)
data class Usage(val today: Period, val week: Period, val month: Period, val daily: List<Day>)
data class WorkPeriod(val ms: Long, val codexMs: Long?, val claudeMs: Long?)
data class Work(val today: WorkPeriod?, val week: WorkPeriod?, val days: List<Day>)
data class Project(
    val id: String, val name: String, val status: String?, val favorite: Boolean, val state: String,
    val latestAt: Long?, val sessions: Long, val subagents: Long, val total: Long?, val codex: Long?, val claude: Long?,
)
data class Projects(val items: List<Project>, val total: Int, val truncated: Boolean)
data class Host(
    val cpuPercent: Double?, val ramTotalMb: Long?, val ramFreeMb: Long?, val diskFreeGb: Long?, val diskTotalGb: Long?,
    val batteryPercent: Double?, val onAc: Boolean?, val uptimeSeconds: Long?,
)

data class Snapshot(
    val schema: Int,
    val generatedAt: Long?,
    val gatewayVersion: String,
    val monitorReachable: Boolean,
    val limits: Section<Limits>,
    val agents: Section<List<SourceState>>,
    val activity: Section<Activity>,
    val usage: Section<Usage>,
    val work: Section<Work>,
    val projects: Section<Projects>,
    val system: Section<Host>,
) {
    companion object {
        const val SUPPORTED_SCHEMA = 1

        fun parse(body: String): Snapshot {
            val root = JSONObject(body)
            val gateway = root.getJSONObject("gateway")
            val sections = root.getJSONObject("sections")
            return Snapshot(
                schema = root.getInt("schema"),
                generatedAt = root.time("generatedAt"),
                gatewayVersion = gateway.optString("version"),
                monitorReachable = gateway.optJSONObject("monitor")?.optBoolean("reachable") == true,
                limits = sections.section("limits", ::limits),
                agents = sections.section("agents", ::agents),
                activity = sections.section("activity", ::activity),
                usage = sections.section("usage", ::usage),
                work = sections.section("work", ::work),
                projects = sections.section("projects", ::projects),
                system = sections.section("system", ::host),
            )
        }

        private fun <T : Any> JSONObject.section(name: String, read: (JSONObject) -> T?): Section<T> {
            val s = optJSONObject(name) ?: return Section("unavailable", null, 0, null, null)
            return Section(s.optString("status", "unavailable"), s.time("asOf"), s.optLong("ttlSeconds"), s.text("reason"), s.obj("data")?.let(read))
        }

        private fun window(o: JSONObject?): Window? {
            val used = o?.number("usedPercent") ?: return null
            return Window(used, o.time("resetsAt"), o.time("capturedAt"))
        }

        private fun limits(d: JSONObject) = Limits(
            window(d.obj("codex")?.obj("fiveHour")), window(d.obj("codex")?.obj("week")),
            window(d.obj("claude")?.obj("fiveHour")), window(d.obj("claude")?.obj("week")),
        )

        private fun agents(d: JSONObject) = listOf("codex", "claude").mapNotNull { source ->
            d.obj("bySource")?.obj(source)?.let {
                SourceState(source, it.optString("state", "unknown"), it.optInt("running"), it.optInt("waiting"), it.time("lastActivityAt"))
            }
        }

        private fun activity(d: JSONObject): Activity {
            val sources = d.optJSONArray("bySource").objects()
            return Activity(d.number("totalTokPerSec"), sources.sumOf { it.optInt("generating") }, sources.sumOf { it.optInt("tools") })
        }

        private fun period(o: JSONObject?): Period {
            val tokens = o?.obj("tokens")
            val by = o?.obj("bySource")
            return Period(
                tokens?.long("counted"), by?.long("codex"), by?.long("claude"),
                o?.long("sessions"), o?.long("prompts"), o?.long("toolCalls"), o?.number("estimatedUsd"),
            )
        }

        private fun usage(d: JSONObject) = Usage(
            period(d.obj("today")), period(d.obj("week")), period(d.obj("month")),
            d.optJSONArray("daily").objects().mapNotNull { day -> day.long("tokens")?.let { Day(day.optString("date"), it) } },
        )

        private fun workPeriod(o: JSONObject?): WorkPeriod? {
            val ms = o?.long("ms") ?: return null
            return WorkPeriod(ms, o.obj("byAgent")?.long("codex"), o.obj("byAgent")?.long("claude"))
        }

        private fun work(d: JSONObject) = Work(
            workPeriod(d.obj("today")), workPeriod(d.obj("week")),
            d.optJSONArray("days").objects().mapNotNull { day -> day.long("ms")?.let { Day(day.optString("date"), it) } },
        )

        private fun projects(d: JSONObject): Projects {
            val items = d.optJSONArray("items").objects().map {
                val tokens = it.obj("tokens")
                Project(
                    it.optString("id"), it.optString("name"), it.text("status"), it.optBoolean("favorite"), it.optString("state", "unknown"),
                    it.time("latestAt"), it.optLong("sessions"), it.optLong("subagents"),
                    tokens?.long("total"), tokens?.long("codex"), tokens?.long("claude"),
                )
            }
            return Projects(items, d.optInt("total", items.size), d.optBoolean("truncated"))
        }

        private fun host(d: JSONObject): Host? {
            val h = d.obj("host") ?: return null
            return Host(
                h.number("cpuPercent"), h.long("ramTotalMb"), h.long("ramFreeMb"), h.long("diskFreeGb"), h.long("diskTotalGb"),
                h.number("batteryPercent"), if (h.isNull("onAc")) null else h.optBoolean("onAc"), h.long("uptimeSeconds"),
            )
        }

        private fun JSONObject.obj(key: String): JSONObject? = optJSONObject(key)
        private fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).ifEmpty { null }
        private fun JSONObject.number(key: String): Double? = (opt(key) as? Number)?.toDouble()
        private fun JSONObject.long(key: String): Long? = (opt(key) as? Number)?.toLong()
        private fun JSONObject.time(key: String): Long? = text(key)?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
        private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
    }
}
