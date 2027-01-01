// tests/fieldAnomalies.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { KIND_IDS } = require("../utils/anomalyCatalog");
const { fieldChunk, fieldAnomalyById, FIELD_ID_RE, FIELD_PRESENCE_CAP } = require("../utils/fieldAnomalies");

const SEED = "golden-seed";

// GOLDEN VECTOR - identical to the client's src/components/game/world/fieldAnomalies.test.js.
// Field anomalies are derived, never stored: the server re-derives the chunk to
// verify a seal, so client and server must agree to the draw. The repos are
// separate, so both pin this table. Change derivation -> regenerate -> update BOTH.
const GOLDEN = [
  { chunk: [0, 0], presence: 0.348598, anomalies: [
    { id: "f:0:0:0", type: "pulsarGlitch", severity: 1, x: 59, y: 198 },
    { id: "f:0:0:1", type: "supernovaChain", severity: 3, x: 303, y: 357 },
  ] },
  { chunk: [1, 0], presence: 0.280199, anomalies: [
    { id: "f:1:0:0", type: "supernovaChain", severity: 3, x: 1906, y: 53 },
  ] },
  { chunk: [-3, -2], presence: 0.599961, anomalies: [
    { id: "f:-3:-2:0", type: "blackHoleMerger", severity: 1, x: -2677, y: -1614 },
  ] },
  { chunk: [7, -11], presence: 0.971635, anomalies: [
    { id: "f:7:-11:0", type: "strangelet", severity: 1, x: 7941, y: -10544 },
    { id: "f:7:-11:1", type: "quantumFluctuation", severity: 1, x: 7557, y: -10484 },
  ] },
  { chunk: [-1, 5], presence: 0.388965, anomalies: [
    { id: "f:-1:5:0", type: "strangelet", severity: 1, x: -241, y: 5180 },
  ] },
  { chunk: [12, 12], presence: 0.208676, anomalies: [
    { id: "f:12:12:0", type: "darkMatterClump", severity: 1, x: 12737, y: 12888 },
    { id: "f:12:12:1", type: "quantumTunneling", severity: 2, x: 12875, y: 12574 },
  ] },
];

const snap = (cx, cy) => {
  const { presence, anomalies } = fieldChunk(SEED, cx, cy);
  return {
    chunk: [cx, cy],
    presence: Number(presence.toFixed(6)),
    anomalies: anomalies.map((a) => ({ id: a.id, type: a.type, severity: a.severity, x: Math.round(a.x), y: Math.round(a.y) })),
  };
};

test("catalog order is pinned", () => {
  assert.deepEqual(KIND_IDS, [
    "blackHoleMerger", "darkMatterClump", "cosmicString", "supernovaChain",
    "quantumFluctuation", "quantumTunneling", "darkEnergySurge", "galacticCollision",
    "magneticReversal", "cosmicVoid", "pulsarGlitch", "strangelet",
  ]);
});

test("derivation draws in a fixed order", () => {
  assert.ok(GOLDEN.length === 6);
  for (const row of GOLDEN) assert.deepEqual(snap(...row.chunk), row);
});

test("ids resolve back to the same anomaly", () => {
  for (const row of GOLDEN) {
    for (const a of row.anomalies) {
      const got = fieldAnomalyById(SEED, a.id);
      assert.ok(got, a.id);
      assert.equal(got.type, a.type);
      assert.equal(got.severity, a.severity);
      assert.equal(Math.round(got.x), a.x);
      assert.equal(Math.round(got.y), a.y);
      assert.equal(Number(got.presence.toFixed(6)), row.presence);
      assert.ok(got.category);
    }
  }
});

test("bad ids are refused", () => {
  for (const id of ["0:0:0", "f:0:0", "f:a:0:0", "first-light", ""]) assert.equal(fieldAnomalyById(SEED, id), null, id);
  const one = GOLDEN.find((r) => r.anomalies.length === 1);
  assert.equal(fieldAnomalyById(SEED, `f:${one.chunk[0]}:${one.chunk[1]}:1`), null);
  assert.equal(fieldAnomalyById(SEED, `f:${one.chunk[0]}:${one.chunk[1]}:2`), null);
  assert.ok(FIELD_ID_RE.test("f:-3:-2:0"));
});

test("GOLDEN includes a two-anomaly chunk, a negative chunk and a chunk above the cap", () => {
  assert.ok(GOLDEN.some((r) => r.anomalies.length === 2));
  assert.ok(GOLDEN.some((r) => r.anomalies.length === 1));
  assert.ok(GOLDEN.some((r) => r.chunk[0] < 0 && r.chunk[1] < 0 && r.presence < FIELD_PRESENCE_CAP));
  assert.ok(GOLDEN.some((r) => r.presence >= FIELD_PRESENCE_CAP));
  assert.equal(FIELD_PRESENCE_CAP, 0.95);
});
