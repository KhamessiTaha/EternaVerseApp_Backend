// tests/surges.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const seedrandom = require("seedrandom");
const { createSurge, settleSurges, surgeOpen, SURGE } = require("../utils/surges");

const NOW = 1_000_000;
let n = 0;
const idFactory = () => `t${n++}`;

const universe = (stability = 0.5) => ({
  currentState: { stabilityIndex: stability },
  anomalies: [],
  lastSurgeAt: null,
});

const surge = (u, over = {}) =>
  createSurge(u, { x: 100, y: -200, now: NOW, rand: seedrandom("surge"), idFactory, ...over });

test("constants are pinned", () => {
  assert.deepEqual(SURGE, {
    RESERVE: 2, LIFETIME_MS: 110000, REVEAL_MS: 34000, MIN_GAP_MS: 60000,
    RING_MIN: 420, RING_MAX: 860, COUNT_MIN: 3, COUNT_MAX: 8,
  });
});

test("a surge makes count tears plus two reserve", () => {
  const u = universe(0.5);
  const r = surge(u);
  assert.equal(r.ok, true);
  assert.equal(r.tears.length, 4 + 2);
  assert.equal(r.tears.filter((t) => t.reserve).length, 2);
  assert.equal(u.anomalies.length, 6);
  for (const t of r.tears) {
    assert.equal(t.surgeId, r.surgeId);
    assert.equal(t.origin, "surge");
    assert.equal(new Date(t.expiresAt).getTime() - NOW, 110000);
    assert.equal(new Date(t.revealAt).getTime() - NOW, 34000);
    assert.equal(t.resolved, false);
    assert.ok(t.severity >= 1 && t.severity <= 3);
    assert.ok(t.category);
  }
  assert.equal(new Date(u.lastSurgeAt).getTime(), NOW);
});

test("requested count is clamped", () => {
  assert.equal(surge(universe(), { count: 20 }).tears.length, 8 + 2);
  assert.equal(surge(universe(), { count: 1 }).tears.length, 3 + 2);
});

test("count follows stability when not requested", () => {
  assert.equal(surge(universe(1)).tears.length, 3 + 2);
  assert.equal(surge(universe(0)).tears.length, 6 + 2);
});

test("tears sit in the ring", () => {
  const r = surge(universe());
  for (const t of r.tears) {
    const d = Math.hypot(t.location.x - 100, t.location.y + 200);
    assert.ok(d >= 420 && d <= 860, String(d));
  }
});

test("severity follows stability", () => {
  const mean = (stab) => {
    const rand = seedrandom(`sev${stab}`);
    let sum = 0, count = 0;
    for (let i = 0; i < 200; i++) {
      const r = createSurge(universe(stab), { x: 0, y: 0, now: NOW, rand, idFactory });
      for (const t of r.tears) { sum += t.severity; count++; }
    }
    return sum / count;
  };
  assert.ok(mean(0) > mean(1));
});

test("one surge at a time", () => {
  const u = universe();
  surge(u);
  assert.equal(surgeOpen(u, NOW + 1000), true);
  assert.deepEqual(surge(u, { now: NOW + 1000 }), { ok: false, status: 409, reason: "surge open" });
  assert.deepEqual(surge(u, { now: NOW + 1000, bypassGap: true }), { ok: false, status: 409, reason: "surge open" });
});

test("minimum gap", () => {
  const u = universe();
  surge(u);
  for (const t of u.anomalies) { t.resolved = true; t.resolvedAt = new Date(NOW + 5000); }
  assert.equal(surgeOpen(u, NOW + 30000), false);
  assert.deepEqual(surge(u, { now: NOW + 30000 }), { ok: false, status: 409, reason: "too soon" });
  assert.equal(surge(u, { now: NOW + 30000, bypassGap: true }).ok, true);
});

test("a gap counts from the last surge start", () => {
  const u = universe();
  surge(u);
  for (const t of u.anomalies) { t.resolved = true; t.resolvedAt = new Date(NOW + 5000); }
  assert.equal(surge(u, { now: NOW + 60000 }).ok, true);
});

test("expired tears are dropped", () => {
  const u = universe();
  surge(u);
  u.anomalies.push({ id: "flare", resolved: false, severity: 2 });
  u.anomalies[0].resolved = true;
  u.anomalies[0].resolvedAt = new Date(NOW + 1000);
  const r = settleSurges(u, NOW + 110001);
  assert.equal(r.expired, 5);
  assert.deepEqual(u.anomalies.map((a) => a.id).sort(), [u.anomalies.find((a) => a.resolved).id, "flare"].sort());
  assert.equal(surgeOpen(u, NOW + 110001), false);
});

test("reserve reveals if the surge is still open at 34 s", () => {
  const u = universe();
  const s = surge(u);
  const live = s.tears.filter((t) => !t.reserve);
  for (const t of live.slice(1)) { t.resolved = true; t.resolvedAt = new Date(NOW + 10000); }
  assert.deepEqual(settleSurges(u, NOW + 33999), { expired: 0, revealed: 0, cancelled: 0 });
  const r = settleSurges(u, NOW + 34000);
  assert.equal(r.revealed, 2);
  assert.equal(u.anomalies.filter((a) => a.reserve).length, 0);
  assert.equal(u.anomalies.length, 6);
});

test("reserve is cancelled if every live tear was sealed before 34 s", () => {
  const u = universe();
  const s = surge(u);
  for (const t of s.tears.filter((t) => !t.reserve)) { t.resolved = true; t.resolvedAt = new Date(NOW + 10000); }
  const r = settleSurges(u, NOW + 40000);
  assert.equal(r.cancelled, 2);
  assert.equal(u.anomalies.length, 4);
  assert.ok(u.anomalies.every((a) => !a.reserve));
});

test("a reserve tear does not hold a surge open", () => {
  const u = universe();
  const s = surge(u);
  for (const t of s.tears.filter((t) => !t.reserve)) { t.resolved = true; t.resolvedAt = new Date(NOW + 10000); }
  assert.equal(surgeOpen(u, NOW + 20000), false);
});
