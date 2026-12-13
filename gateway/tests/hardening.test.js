"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig } = require("../src/config");
const { build } = require("../src/collectors/projects");
const { setAllowedDevices } = require("../src/settings");

test("vadný config.json bránu nespustí a nepřepíše se; chybějící je v pořádku", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-cfg-"));
  const file = path.join(dir, "config.json");
  const load = () => loadConfig({ AMM_DATA_DIR: dir });
  assert.deepEqual(load().allowedDevices, []);
  for (const bad of ["{", "[]", '{"allowedLogins":"a@b"}', '{"allowedDevices":["neni-ip"]}', '{"projectNames":"Anonymous"}', " ".repeat(70_000)]) {
    fs.writeFileSync(file, bad);
    assert.throws(load, /Vadný config\.json/, bad.slice(0, 40));
    assert.throws(() => setAllowedDevices({ dataDir: dir }, ["100.64.0.1"]), /Vadný config\.json/);
    assert.equal(fs.readFileSync(file, "utf8"), bad);
  }
});

test("jména: cesta se neposílá; anonymní režim neposílá ani importovaná jména", () => {
  const meta = {
    projects: [{ id: "11111111-1111-1111-1111-111111111111", name: "Tajný klient", directories: ["/w/a"], status: null, favorite: false, hidden: false }],
    unmapped: [{ directory: "/w/b", name: "/private/test.txt" }, { directory: "/w/c", name: "Vlastní" }],
  };
  const one = (id) => [{ sessionId: id, latest: "2026-01-01T00:00:00Z" }];
  const sessionsPayload = { groups: { "/w/a": one("1"), "/w/b": one("2"), "/w/c": one("3") } };
  const names = (projectNames) => build({ sessionsPayload, meta, salt: "s", projectNames }).items.map((i) => i.name).sort();
  const open = names("basename");
  assert.ok(open.includes("Tajný klient") && open.includes("Vlastní"));
  assert.ok(open.every((n) => !n.includes("/")));
  assert.ok(names("anonymous").every((n) => /^(Projekt|Nezařazený adresář) #\d+$/.test(n)));
});

test("uložené projekty se po změně pravidla pro jména neobnoví", () => {
  const { createManager } = require("../src/manager");
  const { SNAPSHOT_SCHEMA } = require("../src/server");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-pol-"));
  const data = { items: [], total: 0, truncated: false, metaImportedAt: null };
  fs.writeFileSync(path.join(dir, "last-good.json"), JSON.stringify({ version: 1, namePolicy: "basename", sections: { projects: { asOf: 1, data } } }));
  const restored = (namePolicy) => {
    const manager = createManager({ upstream: {}, sections: [{ name: "projects", def: "projects" }], schema: SNAPSHOT_SCHEMA, dataDir: dir, namePolicy, sse: false });
    const value = manager.entries.get("projects").data;
    manager.close();
    return value;
  };
  assert.deepEqual(restored("basename"), data);
  assert.equal(restored("anonymous"), null);
});
