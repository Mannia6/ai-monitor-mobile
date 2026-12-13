"use strict";
// Pracovní čas z hotových segmentů /api/work-report.
// ODVOZENO beze změny logiky z `src/lib/work-report.js` doprovodné desktopové verze AI MONITOR
// (fork Session Observer, MIT; soubor v původním projektu není).
// Změny: ESM -> CommonJS, odstraněny pouze formátovací funkce pro UI. Shoda se zdrojem se hlídá
// porovnávacím testem tests/work-time.test.js (golden test proti originálnímu modulu).
// Pure work-report calculations in Europe/Prague time.
const IDLE_LIMITS = [1, 5, 10, 15, 30];
const DEFAULT_IDLE_LIMIT = 10;
const TIME_ZONE = "Europe/Prague";

const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE });
const wallFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

const pragueDate = (time) => dateFormat.format(time);

function addDays(date, count) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

// Milliseconds of local midnight; correct across daylight-saving changes.
function pragueMidnight(date) {
  const utc = Date.parse(`${date}T00:00:00Z`);
  const offset = (time) => Date.parse(`${wallFormat.format(time).replace(" ", "T")}Z`) - time;
  const guess = utc - offset(utc);
  return utc - offset(guess);
}

function periodRange(preset, anchor, custom, now = Date.now()) {
  const today = pragueDate(now);
  if (preset === "today") return { from: today, to: today };
  if (preset === "yesterday") return { from: addDays(today, -1), to: addDays(today, -1) };
  const date = anchor || today;
  if (preset === "day") return { from: date, to: date };
  if (preset === "week") {
    const monday = addDays(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));
    return { from: monday, to: addDays(monday, 6) };
  }
  if (preset === "month") {
    const first = `${date.slice(0, 7)}-01`;
    return { from: first, to: addDays(`${addDays(first, 32).slice(0, 7)}-01`, -1) };
  }
  const from = custom?.from || today;
  const to = custom?.to || today;
  return from <= to ? { from, to } : { from: to, to: from };
}

// Worked intervals of one session: gaps up to the limit count unless the user was being waited for.
function workIntervals(segments, limitMs) {
  const intervals = [];
  for (const [from, to, tokens, turn] of segments) {
    const last = intervals.at(-1);
    if (last && !turn && from - last.to <= limitMs) {
      last.to = Math.max(last.to, to);
      last.pieces.push([from, tokens]);
    } else intervals.push({ from, to, pieces: [[from, tokens]] });
  }
  return intervals;
}

function splitByDay(interval) {
  const parts = [];
  let from = interval.from;
  do {
    const date = pragueDate(from);
    const midnight = pragueMidnight(addDays(date, 1));
    const to = Math.min(interval.to, midnight);
    parts.push({ date, from, to, tokens: interval.pieces.filter(([time]) => pragueDate(time) === date).reduce((sum, [, tokens]) => sum + tokens, 0) });
    from = midnight;
  } while (from < interval.to);
  return parts;
}

// Elapsed time during which at least one of the intervals was running.
function unionMs(intervals) {
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue;
    total += to - Math.max(from, end);
    end = to;
  }
  return total;
}

function summarize(items, key) {
  const groups = new Map();
  for (const item of items) {
    const group = groups.get(item[key]) || { key: item[key], label: key === "projectId" ? item.project : item[key], work: 0, tokens: 0, intervals: [] };
    group.work += item.ms;
    group.tokens += item.tokens;
    group.intervals.push(...item.intervals);
    groups.set(item[key], group);
  }
  return [...groups.values()].map(({ intervals, ...group }) => ({ ...group, elapsed: unionMs(intervals) })).sort((a, b) => b.work - a.work);
}

/**
 * One row per session and day; work separated by more than the idle limit starts a new row.
 * `projectOf(cwd)` returns { id, name }.
 */
function buildWorkReport(sessions, { from, to, source = "all", project = "all", idleMinutes = DEFAULT_IDLE_LIMIT, projectOf }) {
  const limitMs = idleMinutes * 60_000;
  const start = pragueMidnight(from);
  const end = pragueMidnight(addDays(to, 1));
  const rows = [];
  const projects = new Map();
  for (const session of sessions || []) {
    const target = projectOf(session.cwd);
    const matchesSource = source === "all" || session.source === source;
    const relevant = session.segments.length && session.segments.at(-1)[1] >= start && session.segments[0][0] < end;
    if (!relevant) continue;
    if (matchesSource) projects.set(target.id, target.name);
    if (!matchesSource || (project !== "all" && target.id !== project)) continue;
    let row = null;
    for (const interval of workIntervals(session.segments, limitMs)) {
      for (const part of splitByDay(interval)) {
        if (part.date < from || part.date > to || (part.to - part.from < 1000 && !part.tokens)) continue;
        if (!row || row.date !== part.date || part.from - row.to > limitMs) {
          row = { key: `${session.source}|${session.sessionId}|${part.from}`, sessionId: session.sessionId, source: session.source,
            isSubagent: session.isSubagent, projectId: target.id, project: target.name, date: part.date,
            from: part.from, to: part.to, ms: 0, tokens: 0, intervals: [],
            openFrom: session.segments[0][0], openTo: session.segments.at(-1)[1] };
          rows.push(row);
        }
        row.to = Math.max(row.to, part.to);
        row.ms += part.to - part.from;
        row.tokens += part.tokens;
        row.intervals.push([part.from, part.to]);
      }
    }
  }
  rows.sort((a, b) => a.from - b.from || a.source.localeCompare(b.source));
  const days = [];
  for (let date = from; date <= to && days.length < 400; date = addDays(date, 1)) days.push(date);
  const bySourceDay = (name) => days.map((date) => rows.filter((row) => row.date === date && row.source === name).reduce((sum, row) => sum + row.ms, 0));
  return {
    rows,
    projectOptions: [...projects].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, "cs")),
    agents: summarize(rows, "source"),
    projects: summarize(rows, "projectId"),
    work: rows.reduce((sum, row) => sum + row.ms, 0),
    elapsed: unionMs(rows.flatMap((row) => row.intervals)),
    tokens: rows.reduce((sum, row) => sum + row.tokens, 0),
    days,
    daily: { codex: bySourceDay("codex"), claude: bySourceDay("claude") },
  };
}

module.exports = { IDLE_LIMITS, DEFAULT_IDLE_LIMIT, pragueDate, addDays, pragueMidnight, periodRange, unionMs, buildWorkReport };
