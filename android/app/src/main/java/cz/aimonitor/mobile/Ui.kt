package cz.aimonitor.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

private val Green = Color(0xFF16A34A)
private val Yellow = Color(0xFFD9A400)
private val Red = Color(0xFFDC2626)
private val Blue = Color(0xFF2F6FE4)
private val Gray = Color(0xFF8B93A1)
private val Orange = Color(0xFFE8710A)

private fun levelColor(level: Level) = when (level) {
    Level.GOOD -> Green
    Level.WARN -> Yellow
    Level.BAD -> Red
    Level.NONE -> Gray
}

private fun stateColor(state: String) = when (state) {
    "running" -> Green
    "waiting" -> Yellow
    "recent" -> Blue
    else -> Gray
}

private fun agentColor(source: String) = if (source == "codex") Blue else Orange

val TABS: List<String> get() = listOf(tr("Overview", "Přehled"), tr("Projects", "Projekty"), tr("Usage", "Spotřeba"), tr("System", "Systém"))
private const val PROJECTS_TAB = 1

@Composable
fun App(
    state: UiState,
    onPair: (String, String) -> String?,
    onUnpair: () -> Unit,
    onRefresh: () -> Unit,
    onSecure: (Boolean) -> Unit,
    initialTab: Int = 0,
    fixedNow: Long? = null,
    locked: Boolean = false,
    deviceSecure: Boolean = true,
    onUnlock: () -> Unit = {},
) {
    var now by remember { mutableLongStateOf(fixedNow ?: System.currentTimeMillis()) }
    if (fixedNow == null) {
        LaunchedEffect(state.contactAt, state.problem) { now = System.currentTimeMillis() }
        LaunchedEffect(Unit) {
            while (true) {
                delay(10_000)
                now = System.currentTimeMillis()
            }
        }
    }
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.safeDrawingPadding().imePadding()) {
                if (!state.paired) PairScreen(state.address, onPair)
                // Zamčená aplikace data vůbec nevykreslí.
                else if (locked) LockScreen(deviceSecure, onUnlock, onUnpair)
                else Main(state, now, onPair, onUnpair, onRefresh, onSecure, initialTab)
            }
        }
    }
}

@Composable
private fun LockScreen(deviceSecure: Boolean, onUnlock: () -> Unit, onUnpair: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("AI MONITOR", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        if (deviceSecure) {
            Text(tr("The app is locked.", "Aplikace je zamčená."))
            Button(onClick = onUnlock) { Text(tr("Unlock", "Odemknout")) }
        } else {
            Text(tr("The phone has no screen lock. Set up a PIN or fingerprint, or unpair the app.", "Telefon nemá zámek obrazovky. Nastavte PIN nebo otisk, nebo aplikaci odpárujte."))
            OutlinedButton(onClick = onUnpair) { Text(tr("Unpair and delete data", "Odpárovat a smazat data")) }
        }
    }
}

@Composable
private fun PairScreen(knownAddress: String, onPair: (String, String) -> String?) {
    var address by rememberSaveable { mutableStateOf(knownAddress) }
    // Token se záměrně neukládá do stavu obrazovky.
    var token by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(tr("Pair with your computer", "Spárování s počítačem"), style = MaterialTheme.typography.headlineSmall)
        Text(tr("Tailscale must be on. The app only reads data.", "Na telefonu musí být zapnutý Tailscale. Aplikace data jen čte."))
        OutlinedTextField(
            address, { address = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(tr("Gateway address", "Adresa brány")) }, placeholder = { Text("https://pc.tailnet.ts.net") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
        )
        OutlinedTextField(
            token, { token = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(tr("Device token", "Token zařízení")) }, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
        )
        error?.let { Text(it, color = Red) }
        Button(onClick = { error = onPair(address, token) }, Modifier.fillMaxWidth()) { Text(tr("Pair", "Spárovat")) }
    }
}

@Composable
private fun Main(
    state: UiState,
    now: Long,
    onPair: (String, String) -> String?,
    onUnpair: () -> Unit,
    onRefresh: () -> Unit,
    onSecure: (Boolean) -> Unit,
    initialTab: Int,
) {
    var tab by rememberSaveable { mutableIntStateOf(initialTab) }
    if (state.rejected) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(state.problem.orEmpty(), color = Red, style = MaterialTheme.typography.titleMedium)
            Button(onClick = onUnpair) { Text(tr("Pair again", "Spárovat znovu")) }
        }
        return
    }
    DisposableEffect(tab) {
        onSecure(tab == PROJECTS_TAB)
        onDispose { onSecure(false) }
    }
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("AI MONITOR", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
            Text(
                state.contactAt?.let { tr("Updated", "Spojení") + " ${clock(it, now)} · ${age(it, now)}" } ?: tr("Not connected yet", "Zatím bez spojení"),
                style = MaterialTheme.typography.bodySmall,
            )
        }
        TextButton(onClick = onRefresh, enabled = !state.loading) { Text(if (state.loading) tr("Loading…", "Načítám…") else tr("Refresh", "Obnovit")) }
    }
    state.problem?.let { Banner(if (state.snapshot == null) it else "$it · " + tr("showing the last known state", "zobrazuji poslední známý stav")) }
    if (state.snapshot?.monitorReachable == false) Banner(tr("AI MONITOR is not running on the computer.", "AI MONITOR na počítači neběží."))
    PrimaryTabRow(selectedTabIndex = tab) {
        TABS.forEachIndexed { index, title -> Tab(tab == index, { tab = index }, text = { Text(title, maxLines = 1) }) }
    }
    val snapshot = state.snapshot
    if (snapshot == null) {
        Text(if (state.loading) tr("Loading data…", "Načítám data…") else tr("No data yet.", "Zatím žádná data."), Modifier.padding(20.dp))
        if (tab == 3) Page { PairingCard(state.address, onUnpair) }
        return
    }
    when (tab) {
        0 -> Overview(snapshot, now)
        1 -> ProjectList(snapshot.projects, now)
        2 -> UsagePage(snapshot, now)
        else -> SystemPage(snapshot, state.address, now, onUnpair)
    }
}

@Composable
private fun Banner(text: String) {
    Surface(color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth()) {
        Text(text, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun Page(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        content = content,
    )
}

@Composable
private fun Block(title: String, note: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleSmall)
                note?.let { Text(it, color = Gray, style = MaterialTheme.typography.labelSmall) }
            }
            content()
        }
    }
}

@Composable
private fun Line(label: String, value: String) {
    Row(Modifier.fillMaxWidth()) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Text(value, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun Dot(color: Color) {
    Box(Modifier.size(9.dp).clip(CircleShape).background(color))
}

@Composable
private fun Bar(fraction: Float, color: Color) {
    LinearProgressIndicator(progress = { fraction.coerceIn(0f, 1f) }, Modifier.fillMaxWidth().height(6.dp), color = color, drawStopIndicator = {})
}

@Composable
private fun LimitRow(label: String, window: Window?, now: Long) {
    val view = limitView(window, now)
    Line(label, view.headline)
    view.fraction?.let { Bar(it, levelColor(view.level)) }
    if (view.detail.isNotEmpty()) Text(view.detail, color = Gray, style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun Overview(s: Snapshot, now: Long) = Page {
    val limits = s.limits.data
    listOf("codex" to (limits?.codexFive to limits?.codexWeek), "claude" to (limits?.claudeFive to limits?.claudeWeek)).forEach { (source, pair) ->
        Block(tr("${agentName(source)} limits", "Limity ${agentName(source)}"), sectionNote(s.limits, now)) {
            LimitRow(tr("5 hours", "5 hodin"), pair.first, now)
            LimitRow(tr("Week", "Týden"), pair.second, now)
        }
    }
    Block(tr("Agents", "Agenti"), sectionNote(s.agents, now)) {
        s.agents.data?.forEach { agent ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Dot(stateColor(agent.state))
                Text(agentName(agent.source), Modifier.weight(1f), color = agentColor(agent.source), fontWeight = FontWeight.SemiBold)
                Text(stateLabel(agent.state))
            }
            val counts = tr("working ${agent.running} · waiting ${agent.waiting}", "pracuje ${agent.running} · čeká ${agent.waiting}")
            val last = agent.lastActivityAt?.let { " · " + tr("last activity", "poslední aktivita") + " ${age(it, now)}" }.orEmpty()
            Text(counts + last, color = Gray, style = MaterialTheme.typography.bodySmall)
        } ?: Text(NOT_AVAILABLE)
        s.activity.data?.let { a ->
            val speed = a.tokPerSec?.let { "${it.toInt()} tok/s" } ?: NOT_AVAILABLE
            Line(tr("Generating now / tools", "Právě generuje / nástroje"), "${a.generating} / ${a.tools}")
            Line(tr("Output speed", "Rychlost výstupu"), speed)
        }
    }
    Block(tr("Today", "Dnes"), sectionNote(s.usage, now)) {
        val today = s.usage.data?.today
        Line(tr("Tokens", "Tokeny"), number(today?.tokens))
        Line("Codex", number(today?.codex))
        Line("Claude", number(today?.claude))
        Line(tr("Working time", "Odpracovaný čas"), duration(s.work.data?.today?.ms))
    }
    s.system.data?.let { host ->
        Block(tr("Computer", "Počítač"), sectionNote(s.system, now)) {
            Line(tr("Processor", "Procesor"), percent(host.cpuPercent))
            Line(tr("Free memory", "Volná paměť"), gigabytes(host.ramFreeMb))
            Line(tr("Battery", "Baterie"), battery(host))
        }
    }
}

@Composable
private fun ProjectList(section: Section<Projects>, now: Long) {
    var query by rememberSaveable { mutableStateOf("") }
    val projects = section.data
    if (projects == null) {
        Text(NOT_AVAILABLE, Modifier.padding(20.dp))
        return
    }
    val shown = projects.items
        .filter { it.name.contains(query.trim(), ignoreCase = true) }
        .sortedWith(compareByDescending<Project> { it.favorite }.thenByDescending { it.latestAt ?: 0 })
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(top = 8.dp), singleLine = true, label = { Text(tr("Search projects", "Hledat projekt")) })
            val count = tr("${shown.size} of ${projects.total} projects", "${shown.size} z ${projects.total} projektů") + if (projects.truncated) tr(" (only part transferred)", " (přenesena jen část)") else ""
            val note = sectionNote(section, now)?.let { " · $it" }.orEmpty()
            Text(count + note, color = Gray, style = MaterialTheme.typography.bodySmall)
        }
        items(shown, key = { it.id }) { project ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        (if (project.favorite) "★ " else "") + project.name,
                        fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Dot(stateColor(project.state))
                        val status = projectStatus(project.status)?.let { " · $it" }.orEmpty()
                        Text(stateLabel(project.state) + status + " · ${age(project.latestAt, now)}", style = MaterialTheme.typography.bodySmall)
                    }
                    Text(
                        tr("sessions ${project.sessions} · subagents ${project.subagents} · tokens ${number(project.total)}", "relace ${project.sessions} · pomocní ${project.subagents} · tokeny ${number(project.total)}"),
                        color = Gray, style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        item { Spacer(Modifier.height(12.dp)) }
    }
}

@Composable
private fun PeriodBlock(title: String, period: Period, work: WorkPeriod?, note: String?) = Block(title, note) {
    Line(tr("Tokens", "Tokeny"), number(period.tokens))
    Line("Codex", number(period.codex))
    Line("Claude", number(period.claude))
    period.sessions?.let { Line(tr("Sessions", "Relace"), number(it)) }
    period.prompts?.let { Line(tr("Prompts", "Zadání"), number(it)) }
    Line(tr("Estimated cost", "Odhad nákladů"), usd(period.usd))
    if (work != null) {
        Line(tr("Working time", "Odpracovaný čas"), duration(work.ms))
        Text("Codex ${duration(work.codexMs)} · Claude ${duration(work.claudeMs)} " + tr("(overlap counted once in the total)", "(souběh se v součtu počítá jednou)"), color = Gray, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun Chart(days: List<Day>, format: (Long) -> String) {
    val last = days.takeLast(14)
    val top = last.maxOfOrNull { it.value } ?: 0
    last.reversed().forEach { day ->
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(shortDate(day.date), Modifier.fillMaxWidth(0.16f), style = MaterialTheme.typography.bodySmall)
            Box(Modifier.weight(1f).height(10.dp)) {
                if (top > 0) Box(Modifier.fillMaxHeight().fillMaxWidth(day.value.toFloat() / top).background(Blue))
            }
            Text(format(day.value), style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun UsagePage(s: Snapshot, now: Long) = Page {
    val usage = s.usage.data
    if (usage == null) Block(tr("Usage", "Spotřeba")) { Text(NOT_AVAILABLE) }
    else {
        PeriodBlock(tr("Today", "Dnes"), usage.today, s.work.data?.today, sectionNote(s.usage, now))
        PeriodBlock(tr("Week", "Týden"), usage.week, s.work.data?.week, sectionNote(s.usage, now))
        PeriodBlock(tr("Month", "Měsíc"), usage.month, null, sectionNote(s.usage, now))
        Block(tr("Tokens by day", "Tokeny po dnech")) { Chart(usage.daily) { number(it) } }
    }
    s.work.data?.let { work -> Block(tr("Time by day", "Čas po dnech"), sectionNote(s.work, now)) { Chart(work.days) { duration(it) } } }
}

private fun gigabytes(mb: Long?) = if (mb == null) NOT_AVAILABLE else "%.1f GB".format(textLocale(), mb / 1024.0)

private fun battery(host: Host): String {
    val level = host.batteryPercent ?: return NOT_AVAILABLE
    return "${level.toInt()} %" + if (host.onAc == true) tr(" · plugged in", " · na síti") else ""
}

@Composable
private fun PairingCard(address: String, onUnpair: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    Block(tr("Pairing", "Spárování")) {
        Text(address, style = MaterialTheme.typography.bodySmall)
        Text(tr("App lock: at start and after 5 minutes away", "Zámek aplikace: po spuštění a po 5 minutách mimo aplikaci"), style = MaterialTheme.typography.bodySmall, color = Gray)
        OutlinedButton(onClick = { if (confirm) onUnpair() else confirm = true }) {
            Text(if (confirm) tr("Really unpair and delete data", "Opravdu odpárovat a smazat data") else tr("Unpair", "Odpárovat"))
        }
    }
}

@Composable
private fun SystemPage(s: Snapshot, address: String, now: Long, onUnpair: () -> Unit) = Page {
    Block(tr("Computer", "Počítač"), sectionNote(s.system, now)) {
        val host = s.system.data
        if (host == null) Text(NOT_AVAILABLE)
        else {
            Line(tr("Processor", "Procesor"), percent(host.cpuPercent))
            Line(tr("Free memory", "Volná paměť"), "${gigabytes(host.ramFreeMb)} / ${gigabytes(host.ramTotalMb)}")
            Line(tr("Free disk space", "Volné místo"), "${host.diskFreeGb ?: "?"} / ${host.diskTotalGb ?: "?"} GB")
            Line(tr("Battery", "Baterie"), battery(host))
            Line(tr("Uptime", "Doba běhu"), duration(host.uptimeSeconds?.times(1000)))
        }
    }
    Block(tr("Services", "Služby")) {
        Line("AI MONITOR", if (s.monitorReachable) tr("running", "běží") else tr("not running", "neběží"))
        Line(tr("Gateway", "Brána"), s.gatewayVersion)
        Line(tr("Data created", "Data vytvořena"), s.generatedAt?.let { clock(it, now) } ?: NOT_AVAILABLE)
    }
    PairingCard(address, onUnpair)
}

/** „2026-12-13“ → „13. 12.“ */
private fun shortDate(date: String): String {
    val parts = date.split("-")
    if (parts.size != 3) return date
    if (isCzech()) return "${parts[2].trimStart('0')}. ${parts[1].trimStart('0')}."
    return runCatching { java.time.LocalDate.parse(date).format(java.time.format.DateTimeFormatter.ofPattern("d MMM", textLocale())) }.getOrDefault(date)
}
