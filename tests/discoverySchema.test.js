// tests/discoverySchema.test.js
//
// The validator and the Mongoose schema each keep their own list of what a
// discovery can be, and nothing tied them together. They drifted: the
// validator learned `star` and `planet` (Cosmic Scales) but the schema's
// category enum never did, so every star or planet scan was ACCEPTED by
// prepareDiscoveries and then thrown out at save() - a 500 for the whole
// request. The client re-queued it, and the retry flush sends the queue as one
// batch, so a single star poisoned every discovery behind it for the session.
//
// This test runs every kind of discovery the validator can emit through the
// real schema (validateSync - no database needed). If the two lists ever
// drift again, it fails here instead of silently in production.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Universe = require("../models/Universe");
const { prepareDiscoveries } = require("../utils/discoveryValidator");
const { wonderForCell } = require("../utils/wonders");
const { buildEchoes } = require("../utils/echoes");

/** Only the errors on the discoveries array - the rest of the doc is empty on purpose. */
const discoveryErrors = (accepted) => {
  const err = new Universe({ discoveries: accepted }).validateSync();
  return Object.entries(err?.errors || {})
    .filter(([path]) => path.startsWith("discoveries"))
    .map(([path, e]) => `${path}: ${e.message}`);
};

test("every discovery category the validator accepts is one the schema can save", () => {
  const [echo] = buildEchoes("schema", {
    fallen: [{ universeId: "old", name: "Before", endCondition: "heat-death", endedAt: new Date() }],
  }, "now");
  const universe = {
    seed: "schema",
    discoveries: [],
    anomalies: [{ id: "anom_1", type: "supernovaChain", severity: 5 }],
    echoes: [echo],
  };
  const w = wonderForCell("schema", 0, 0); // the origin cell always holds one
  const raw = [
    { id: w.id, category: "wonder", objectClass: w.kind, location: { x: w.x, y: w.y } },
    { id: echo.id, category: "echo", objectClass: echo.kind, location: { x: echo.x, y: echo.y } },
    { id: "obj:1:2:0", category: "galaxy", objectClass: "Sb", location: { x: 1, y: 2 } },
    { id: "obj:1:2:1", category: "nebula", objectClass: "nebula", location: { x: 1, y: 2 } },
    { id: "obj:1:2:2", category: "phenomenon", objectClass: "quasar", location: { x: 1, y: 2 } },
    { id: "anom_1", category: "anomaly", location: { x: 1, y: 2 } },
    { id: "s:0:0:1", category: "star", objectClass: "O", location: { x: 1, y: 2 } },
    { id: "p:seed:0", category: "planet", objectClass: "terran", location: { x: 1, y: 2 } },
  ];
  const { accepted, rejected } = prepareDiscoveries(universe, raw);

  assert.deepEqual(rejected, [], "fixture should be entirely valid input");
  assert.equal(accepted.length, raw.length);
  assert.deepEqual(discoveryErrors(accepted), []);
});

test("every rarity the validator can assign is one the schema can save", () => {
  // Anomaly severities 1-5 cover common..exceptional; a Wonder is legendary.
  const universe = {
    seed: "schema",
    discoveries: [],
    anomalies: [1, 2, 3, 4, 5].map((s) => ({ id: `a${s}`, type: "cosmicVoid", severity: s })),
  };
  const w = wonderForCell("schema", 0, 0);
  const raw = [
    ...[1, 2, 3, 4, 5].map((s) => ({ id: `a${s}`, category: "anomaly", location: { x: 0, y: 0 } })),
    { id: w.id, category: "wonder", objectClass: w.kind, location: { x: w.x, y: w.y } },
  ];
  const { accepted } = prepareDiscoveries(universe, raw);
  assert.deepEqual(
    [...new Set(accepted.map((d) => d.rarity))].sort(),
    ["common", "exceptional", "legendary", "rare", "uncommon"]
  );
  assert.deepEqual(discoveryErrors(accepted), []);
});
