// tests/anomalyRoutes.test.js
//
// The one resolve route and the surge route, end to end through the local
// (desktop) server - the same harness as tests/localServer.test.js.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startLocalServer, LOCAL_KEY_HEADER } = require("../local/server");
const { fieldChunk, FIELD_PRESENCE_CAP } = require("../utils/fieldAnomalies");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ev-anomaly-"));
let server;
let token;
let id;
let seed;
let userId;

async function call(method, route, { body } = {}) {
  const headers = { "content-type": "application/json", [LOCAL_KEY_HEADER]: server.accessKey };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${server.port}${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

// Field anomalies this world's seed really has, below the presence cap.
function fieldIds(count) {
  const out = [];
  for (let cx = -20; cx <= 20 && out.length < count; cx++) {
    const { presence, anomalies } = fieldChunk(seed, cx, -cx);
    if (presence < FIELD_PRESENCE_CAP) out.push(anomalies[0].id);
  }
  return out;
}

async function asAdmin(fn) {
  const User = require("../models/User");
  await User.updateOne({ _id: userId }, { $set: { isAdmin: true } });
  try { return await fn(); } finally { await User.updateOne({ _id: userId }, { $set: { isAdmin: false } }); }
}

before(async () => {
  console.log = () => {};
  server = await startLocalServer({ dataDir });
  const auth = await call("POST", "/api/auth/local");
  token = auth.body.token;
  userId = auth.body.userId;
  const created = await call("POST", "/api/universe", { body: { name: "Tears" } });
  id = created.body.universe._id;
  seed = created.body.universe.seed;
});

after(async () => {
  await server?.close();
});

test("resolve-minor is gone", async () => {
  const res = await call("POST", `/api/universe/${id}/resolve-minor`, { body: { anomalyId: "0:0:0", severity: 1 } });
  assert.equal(res.status, 404);
});

test("a field seal bumps metrics, the daily and returns newAchievements", async () => {
  const [fid, negative] = fieldIds(2);
  const res = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: fid, accuracy: 80 } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.ok, true);
  assert.ok(Array.isArray(res.body.newAchievements));
  assert.equal(res.body.anomaly.awake, false);
  assert.equal(res.body.anomaly.origin, "field");
  assert.ok(res.body.reward >= 4);
  assert.ok(res.body.daily === undefined || typeof res.body.daily === "object");
  assert.equal(res.body.universe.metrics.anomaliesResolved, 1);
  assert.deepEqual(res.body.universe.sealedField, [fid]);

  const again = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: fid, accuracy: 80 } });
  assert.equal(again.status, 409);
  assert.equal(again.body.duplicate, true);

  assert.ok(negative.startsWith("f:-"), negative);
  const neg = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: negative, accuracy: 80 } });
  assert.equal(neg.status, 200, neg.text);
});

test("an unknown id is refused with 400", async () => {
  const res = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: "made-up" } });
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
});

test("only awake seals write a chronicle event", async () => {
  const resolvedEvents = (u) => u.significantEvents.filter((e) => e.type === "anomaly_resolved").length;
  const start = resolvedEvents((await call("GET", `/api/universe/${id}`)).body.universe);

  const [, , fid] = fieldIds(3);
  const field = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: fid } });
  assert.equal(field.status, 200, field.text);
  assert.equal(resolvedEvents(field.body.universe), start);

  const spawned = await asAdmin(() => call("POST", `/api/universe/${id}/dev/spawn-anomalies`, { body: { count: 1 } }));
  assert.equal(spawned.status, 200, spawned.text);
  const flare = spawned.body.created[0];
  assert.equal(flare.origin, "flare");
  const sealed = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: flare.id, accuracy: 96 } });
  assert.equal(sealed.status, 200, sealed.text);
  assert.equal(sealed.body.anomaly.awake, true);
  assert.equal(resolvedEvents(sealed.body.universe), start + 1);
});

test("surge creates tears and refuses a second", async () => {
  const first = await call("POST", `/api/universe/${id}/surge`, { body: { x: 50, y: 60 } });
  assert.equal(first.status, 200, first.text);
  assert.ok(first.body.surgeId);
  assert.equal(first.body.tears.filter((t) => t.reserve).length, 2);
  const stored = first.body.universe.anomalies.filter((a) => a.surgeId === first.body.surgeId);
  assert.equal(stored.length, first.body.tears.length, "tears survive the schema");
  assert.ok(stored.every((a) => a.origin === "surge" && a.expiresAt && a.revealAt));

  const second = await call("POST", `/api/universe/${id}/surge`, { body: { x: 50, y: 60 } });
  assert.equal(second.status, 409);

  const bad = await call("POST", `/api/universe/${id}/surge`, { body: { x: "here" } });
  assert.equal(bad.status, 400);
});

test("cascade reason skips the gap but not an open surge", async () => {
  const open = await call("POST", `/api/universe/${id}/surge`, { body: { x: 0, y: 0, reason: "cascade", count: 3 } });
  assert.equal(open.status, 409, "the first surge is still open");

  const u = (await call("GET", `/api/universe/${id}`)).body.universe;
  const live = u.anomalies.filter((a) => a.surgeId && !a.resolved && !a.reserve);
  for (const t of live) {
    const r = await call("POST", `/api/universe/${id}/resolve-anomaly`, { body: { anomalyId: t.id } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.anomaly.origin, "surge");
  }

  const tooSoon = await call("POST", `/api/universe/${id}/surge`, { body: { x: 0, y: 0 } });
  assert.equal(tooSoon.status, 409);
  const cascade = await call("POST", `/api/universe/${id}/surge`, { body: { x: 0, y: 0, reason: "cascade", count: 3 } });
  assert.equal(cascade.status, 200, cascade.text);
  assert.equal(cascade.body.tears.length, 3 + 2);
});
