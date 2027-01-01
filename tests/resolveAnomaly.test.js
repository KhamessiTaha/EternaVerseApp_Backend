// tests/resolveAnomaly.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveAnyAnomaly, SEALED_FIELD_CAP, FIRST_LIGHT_ID } = require("../utils/resolveAnomaly");
const { RP_BY_SEVERITY, anomalyReward } = require("../utils/anomalyRewards");
const Universe = require("../models/Universe");

const NOW = 5_000_000;

// From the golden table in tests/fieldAnomalies.test.js (seed "golden-seed").
const FIELD = { id: "f:0:0:1", severity: 3 };          // presence 0.35
const NEGATIVE = { id: "f:-3:-2:0", severity: 1 };     // presence 0.60
const ABOVE_CAP = "f:7:-11:0";                          // presence 0.97

const universe = (anomalies = []) => ({
  seed: "golden-seed",
  currentState: { stabilityIndex: 0.5, stabilityCeiling: 1, entropy: 1e7, energyBudget: 0.5 },
  research: { points: 0, totalEarned: 0 },
  metrics: {},
  anomalies,
  sealedField: [],
});

const seal = (u, anomalyId, over = {}) =>
  resolveAnyAnomaly(u, { anomalyId, accuracy: 75, multiplier: 1, now: NOW, ...over });

test("a field anomaly that exists pays dormant and dedups", () => {
  const u = universe();
  const r = seal(u, FIELD.id);
  assert.equal(r.ok, true);
  assert.equal(r.anomaly.awake, false);
  assert.equal(r.anomaly.origin, "field");
  assert.equal(r.anomaly.severity, FIELD.severity);
  assert.equal(r.reward, RP_BY_SEVERITY[FIELD.severity - 1]);
  assert.equal(r.entropyReduction, 0);
  assert.deepEqual(u.sealedField, [FIELD.id]);
  assert.equal(u.metrics.anomaliesResolved, 1);

  const again = seal(u, FIELD.id);
  assert.deepEqual(again, { ok: false, status: 409, reason: "already resolved", duplicate: true });
});

test("a negative-chunk field id resolves", () => {
  const r = seal(universe(), NEGATIVE.id);
  assert.equal(r.ok, true);
  assert.equal(r.anomaly.severity, NEGATIVE.severity);
});

test("a field id above the presence cap is refused", () => {
  assert.deepEqual(seal(universe(), ABOVE_CAP), { ok: false, status: 400, reason: "not found" });
});

test("a field index past the chunk's count is refused", () => {
  assert.equal(seal(universe(), "f:1:0:1").status, 400);
});

test("first light pays once", () => {
  const u = universe();
  const r = seal(u, FIRST_LIGHT_ID);
  assert.equal(FIRST_LIGHT_ID, "first-light");
  assert.equal(r.ok, true);
  assert.equal(r.anomaly.awake, false);
  assert.equal(r.anomaly.severity, 1);
  assert.equal(r.anomaly.type, "blackHoleMerger");
  assert.equal(seal(u, FIRST_LIGHT_ID).status, 409);
});

test("a stored flare pays awake", () => {
  const u = universe([{ id: "fl", type: "cosmicVoid", category: "structural", severity: 2, resolved: false, origin: "flare" }]);
  const r = seal(u, "fl");
  assert.equal(r.ok, true);
  assert.equal(r.anomaly.awake, true);
  assert.equal(r.anomaly.origin, "flare");
  assert.ok(Math.abs(r.stabilityBoost - 0.040 * 2) < 1e-12);
  assert.equal(u.anomalies[0].resolved, true);
  assert.equal(new Date(u.anomalies[0].resolvedAt).getTime(), NOW);
  assert.equal(seal(u, "fl").status, 409);
});

// Waiting must not pay: an anomaly left to escalate drains more while it
// waits and is harder to seal, but pays and refills on its spawn severity.
test("an escalated anomaly pays and refills on the severity it spawned with", () => {
  const u = universe([{ id: "esc", type: "cosmicVoid", category: "structural", severity: 5, baseSeverity: 2, resolved: false, origin: "flare" }]);
  const r = seal(u, "esc");
  const atSpawn = anomalyReward({ severity: 2, awake: true, accuracy: 75 });
  assert.equal(r.ok, true);
  assert.equal(r.reward, atSpawn.reward);
  assert.ok(Math.abs(r.stabilityBoost - atSpawn.stabilityBoost) < 1e-12);
  assert.equal(r.anomaly.severity, 5, "it reports the severity you fought");
});

test("a stored anomaly with no origin reads as a flare", () => {
  const u = universe([{ id: "old", type: "cosmicVoid", severity: 1, resolved: false }]);
  assert.equal(seal(u, "old").anomaly.origin, "flare");
});

test("an expired tear is refused", () => {
  const u = universe([{ id: "t", type: "strangelet", severity: 1, resolved: false, origin: "surge", surgeId: "s", expiresAt: new Date(NOW - 1) }]);
  assert.deepEqual(seal(u, "t"), { ok: false, status: 400, reason: "expired" });
});

test("a hidden reserve tear is refused, a revealed one pays", () => {
  const tear = { id: "r", type: "strangelet", severity: 1, resolved: false, origin: "surge", surgeId: "s", expiresAt: new Date(NOW + 1000) };
  assert.equal(seal(universe([{ ...tear, reserve: true }]), "r").status, 400);
  const r = seal(universe([{ ...tear, reserve: false }]), "r");
  assert.equal(r.ok, true);
  assert.equal(r.anomaly.origin, "surge");
});

test("an unknown id is refused", () => {
  assert.deepEqual(seal(universe(), "nope"), { ok: false, status: 400, reason: "not found" });
});

test("sealedField is capped at 4000", () => {
  assert.equal(SEALED_FIELD_CAP, 4000);
  const u = universe();
  u.sealedField = Array.from({ length: 4000 }, (_, i) => `f:999:999:${i}`);
  seal(u, FIELD.id);
  assert.equal(u.sealedField.length, 4000);
  assert.equal(u.sealedField[3999], FIELD.id);
  assert.equal(u.sealedField[0], "f:999:999:1");
});

test("the containment multiplier scales the reward", () => {
  const r = seal(universe(), FIELD.id, { multiplier: 2 });
  assert.equal(r.reward, RP_BY_SEVERITY[FIELD.severity - 1] * 2);
});

test("the anomaly schema keeps the base severity through a save", () => {
  const doc = new Universe({ anomalies: [{ id: "a", type: "cosmicVoid", severity: 5, baseSeverity: 2 }] });
  assert.equal(doc.anomalies[0].baseSeverity, 2);
});
