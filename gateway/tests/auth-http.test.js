"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { startStack } = require("./helpers/app");
const { createAuth, addToken, revokeToken, rotateToken } = require("../src/auth");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "amm-auth-"));

test("T-A1: bez tokenu / špatný / odvolaný token → stejná 401", async () => {
  const s = await startStack();
  try {
    const none = await s.request("/v1/snapshot", { auth: false });
    const bad = await s.request("/v1/snapshot", { headers: { Authorization: "Bearer amm1_nesmysl" }, auth: false });
    assert.equal(none.status, 401); assert.equal(bad.status, 401); assert.equal(none.text, bad.text);
    revokeToken(s.dir, require("../src/auth").loadTokens(s.dir)[0].id); s.app.auth.reload();
    const revoked = await s.request("/v1/snapshot");
    assert.equal(revoked.status, 401); assert.equal(revoked.text, none.text);
  } finally { await s.stop(); }
});

test("token je uložen jen jako SHA-256 hash, soubory 0600", async () => {
  const dir = tmp(); const { token } = addToken(dir, "tel");
  const file = path.join(dir, "tokens.json"); const text = fs.readFileSync(file, "utf8");
  assert.ok(!text.includes(token)); assert.match(token, /^amm1_[A-Za-z0-9_-]{43}$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true });
});

test("rotace: starý token přestane platit, nový platí", () => {
  const dir = tmp(); const a = addToken(dir, "x"); const auth = createAuth({ dataDir: dir });
  const ok = (t) => auth.check({ headers: { authorization: `Bearer ${t}` }, remote: "r" }).ok;
  assert.ok(ok(a.token)); const b = rotateToken(dir, a.id); auth.reload();
  assert.equal(ok(a.token), false); assert.ok(ok(b.token));
  fs.rmSync(dir, { recursive: true });
});

test("T-A2/A3: identita Tailscale – chybějící/cizí login → 403, správný → 200", async () => {
  const s = await startStack({ overrides: { allowedLogins: ["me@example.test"] } });
  try {
    assert.equal((await s.request("/v1/health")).status, 403);
    assert.equal((await s.request("/v1/health", { headers: { "Tailscale-User-Login": "jiny@example.test" } })).status, 403);
    assert.equal((await s.request("/v1/health", { headers: { "Tailscale-User-Login": "me@example.test" } })).status, 200);
  } finally { await s.stop(); }
});

test("T-A4: 5 špatných tokenů → 429 a zámek (i pro platný token); po vypršení znovu 200; exponenciální prodloužení", () => {
  const dir = tmp(); const { token } = addToken(dir, "x"); let now = 1_000_000;
  const auth = createAuth({ dataDir: dir, clock: () => now });
  const bad = () => auth.check({ headers: { authorization: "Bearer zly" }, remote: "r" });
  const good = () => auth.check({ headers: { authorization: `Bearer ${token}` }, remote: "r" });
  for (let i = 0; i < 4; i += 1) assert.equal(bad().status, 401);
  assert.equal(bad().status, 429);
  const locked = good(); assert.equal(locked.status, 429); assert.ok(locked.retryAfter >= 899);
  now += 15 * 60_000 + 1; assert.ok(good().ok);
  for (let i = 0; i < 4; i += 1) bad(); const second = bad(); assert.equal(second.status, 429); assert.ok(second.retryAfter >= 1799, "druhý zámek je delší");
  fs.rmSync(dir, { recursive: true });
});

test("rate-limit platného tokenu: 61. požadavek za minutu → 429, další minuta znovu povolena", () => {
  const dir = tmp(); const { token } = addToken(dir, "x"); let now = 60_000 * 1000;
  const auth = createAuth({ dataDir: dir, clock: () => now });
  const go = () => auth.check({ headers: { authorization: `Bearer ${token}` }, remote: "r" });
  for (let i = 0; i < 60; i += 1) assert.ok(go().ok);
  assert.equal(go().status, 429); now += 60_000; assert.ok(go().ok);
  fs.rmSync(dir, { recursive: true });
});

test("T-A5: POST/PUT/DELETE/PATCH → 405 s Allow; HEAD povolen", async () => {
  const s = await startStack();
  try {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) { const r = await s.request("/v1/snapshot", { method, body: "{}" }); assert.equal(r.status, 405, method); assert.equal(r.headers.allow, "GET, HEAD"); }
    const h = await s.request("/v1/health", { method: "HEAD" }); assert.equal(h.status, 200); assert.equal(h.text, "");
    assert.equal(s.fake.methods.filter((m) => m !== "GET").length, 0, "upstream nikdy nedostal jinou metodu než GET");
  } finally { await s.stop(); }
});

test("T-A6: cizí cesty, traverzace, extrémně dlouhé URL → 404/400/414, žádný přístup k souborům a upstream nevolán", async () => {
  const s = await startStack();
  try {
    for (const p of ["/api/limits", "/api/sessions", "/api/events", "/v1/../../etc/passwd", "/v1/snapshot/../../x", "/%2e%2e/%2e%2e/etc/passwd", "/v1/", "/", "/v1/projects/meta", "/v1/snapshot%00"]) {
      const r = await s.request(p); assert.ok([400, 404].includes(r.status), `${p} → ${r.status}`);
      assert.ok(!r.text.includes("root:"), p);
    }
    assert.equal((await s.request(`/v1/snapshot?${"a".repeat(3000)}`)).status, 414);
    assert.deepEqual(s.fake.calls, {}, "žádné upstream volání z cizích cest");
  } finally { await s.stop(); }
});

test("T-A7: Origin/Host cizí → bez CORS hlaviček; žádné Access-Control-*", async () => {
  const s = await startStack();
  try {
    const r = await s.request("/v1/health", { headers: { Origin: "https://evil.example", Host: "evil.example" } });
    assert.equal(r.status, 200); assert.ok(!Object.keys(r.headers).some((h) => h.startsWith("access-control-")));
    const pre = await s.request("/v1/health", { method: "OPTIONS" }); assert.equal(pre.status, 405);
  } finally { await s.stop(); }
});

test("brána naslouchá jen na 127.0.0.1", async () => {
  const s = await startStack();
  try { const info = s.app.server.address(); assert.equal(info.address, "127.0.0.1");
    // pokus o připojení na jinou lokální adresu (pokud existuje) musí selhat
    const other = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === "IPv4");
    if (other) await assert.rejects(new Promise((res, rej) => { const c = net.connect(info.port, other.address); c.on("connect", () => { c.destroy(); res(); }); c.on("error", rej); }));
  } finally { await s.stop(); }
});

test("odpovědi chyb neprozrazují cesty ani stack trace", async () => {
  const f = require("./helpers/fixtures").make(); f.obsLive = "nesmysl";
  const s = await startStack({ fixtures: f });
  try { const r = await s.request("/v1/snapshot"); assert.ok(!/at .*\.js|node_modules|\/home\//.test(r.text)); } finally { await s.stop(); }
});

test("konfigurace odmítne upstream mimo loopback a port mimo rozsah", () => {
  const { loadConfig } = require("../src/config");
  const env = (e) => ({ AMM_DATA_DIR: tmp(), ...e });
  assert.throws(() => loadConfig(env({ AMM_UPSTREAM: "http://10.0.0.5:8788" })));
  assert.throws(() => loadConfig(env({ AMM_UPSTREAM: "https://127.0.0.1:8788" })));
  assert.throws(() => loadConfig(env({ AMM_PORT: "80" })));
  assert.equal(loadConfig(env({})).host, "127.0.0.1"); assert.equal(loadConfig(env({})).port, 8799);
});

test("povolená zařízení: jiná nebo chybějící tailnet adresa → 403", async () => {
  const s = await startStack({ overrides: { allowedDevices: ["100.64.0.2", "fd7a:115c:a1e0::2"] } });
  try {
    const get = (ip) => s.request("/v1/health", { headers: ip ? { "X-Forwarded-For": ip } : {} });
    assert.equal((await get()).status, 403);
    assert.equal((await get("100.64.0.3")).status, 403);
    assert.equal((await get("100.64.0.2, 100.64.0.3")).status, 403);
    assert.equal((await get("100.64.0.2")).status, 200);
    assert.equal((await get("fd7a:115c:a1e0::2")).status, 200);
  } finally { await s.stop(); }
});

test("zámek pokusů je po zařízeních: špatné tokeny z jedné adresy neblokují jinou", async () => {
  const s = await startStack();
  try {
    const bad = (ip) => s.request("/v1/health", { headers: { Authorization: "Bearer spatny", "X-Forwarded-For": ip } });
    for (let i = 0; i < 5; i++) await bad("100.64.0.9");
    assert.equal((await s.request("/v1/health", { headers: { "X-Forwarded-For": "100.64.0.9" } })).status, 429);
    assert.equal((await s.request("/v1/health", { headers: { "X-Forwarded-For": "100.64.0.2" } })).status, 200);
  } finally { await s.stop(); }
});

test("důvod odmítnutí v záznamu: tvar hlavičky a shody, nikdy token, login ani adresa", () => {
  const dir = tmp(); const { token } = addToken(dir, "x");
  const auth = createAuth({ dataDir: dir, allowedLogins: ["me@example.test"], allowedDevices: ["100.64.0.2"] });
  const why = (headers) => auth.check({ headers, remote: "r" }).why;
  assert.match(why({}), /hlavička chybí/);
  assert.match(why({ authorization: `bearer ${token}` }), /špatný tvar/);
  const other = why({ authorization: "Bearer amm1_jiny", "x-forwarded-for": "100.64.0.2", "tailscale-user-login": "me@example.test" });
  assert.match(other, /délka 9, předpona ano; identita souhlasí; zařízení souhlasí/);
  const forbidden = why({ authorization: `Bearer ${token}`, "tailscale-user-login": "me@example.test", "x-forwarded-for": "100.64.0.3" });
  assert.match(forbidden, /zařízení nesouhlasí/);
  for (const line of [other, forbidden]) assert.ok(![token, "amm1_jiny", "example.test", "100.64"].some((s) => line.includes(s)));
});
