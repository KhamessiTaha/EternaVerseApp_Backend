// tests/wonders.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { wonderForCell, verifyWonderClaim, WONDER_KINDS, wonderKind } = require("../utils/wonders");
const { prepareDiscoveries } = require("../utils/discoveryValidator");
const { evaluate } = require("../utils/achievements");

// GOLDEN VECTOR - identical to the client's src/components/game/world/wonders.test.js.
// The server regenerates placement to verify claims, so client and server must
// agree to the draw. The repos are separate, so neither imports the other:
// both pin this table. Change placement -> regenerate -> update BOTH.
const GOLDEN = [
  { cell: [0, 0], kind: "bulletCluster", chunk: [5, 4], x: 5612, y: 4632, designation: 7710, webClass: "cluster" },
  { cell: [1, 0], kind: "bulletCluster", chunk: [14, 4], x: 14396, y: 4628, designation: 1891, webClass: "cluster" },
  { cell: [0, 1], kind: null },
  { cell: [-1, -1], kind: null },
  { cell: [2, -3], kind: "stellarStream", chunk: [20, -20], x: 20246, y: -19273, designation: 4460, webClass: "filament" },
  { cell: [-4, 5], kind: null },
  { cell: [7, 7], kind: null },
  { cell: [-6, -2], kind: "einsteinRing", chunk: [-43, -10], x: -42233, y: -9199, designation: 5499, webClass: "filament" },
  { cell: [3, 3], kind: null },
  { cell: [10, -10], kind: null },
];

test("golden vector: server placement matches the client draw for draw", () => {
  for (const g of GOLDEN) {
    const w = wonderForCell("golden-hunt", ...g.cell);
    if (g.kind === null) { assert.equal(w, null, `cell ${g.cell}`); continue; }
    assert.deepEqual(
      { kind: w.kind, chunk: [w.chunkX, w.chunkY], x: Math.round(w.x), y: Math.round(w.y), designation: w.designation, webClass: w.webClass },
      { kind: g.kind, chunk: g.chunk, x: g.x, y: g.y, designation: g.designation, webClass: g.webClass },
      `cell ${g.cell}`
    );
  }
});

/** A truthful claim, exactly as the client's ScanSystem would send it. */
const claimFor = (seed, cellX, cellY) => {
  const w = wonderForCell(seed, cellX, cellY);
  return {
    id: w.id, name: `EVW ${w.designation}`, category: "wonder",
    objectClass: w.kind, location: { x: w.x, y: w.y },
  };
};

test("a true claim verifies", () => {
  const w = verifyWonderClaim("verify", claimFor("verify", 0, 0));
  assert.ok(w);
  assert.equal(w.id, "won:0:0");
});

test("forged claims are refused: wrong kind, moved, wrong universe, empty cell, junk id", () => {
  const real = claimFor("verify", 0, 0);
  const otherKind = WONDER_KINDS.find((k) => k.id !== real.objectClass).id;
  assert.equal(verifyWonderClaim("verify", { ...real, objectClass: otherKind }), null, "wrong kind");
  assert.equal(verifyWonderClaim("verify", { ...real, location: { x: real.location.x + 400, y: real.location.y } }), null, "moved");
  assert.equal(verifyWonderClaim("some-other-universe", real), null, "another universe's sky");
  assert.equal(verifyWonderClaim("verify", { ...real, id: "won:abc:1" }), null, "junk id");
  assert.equal(verifyWonderClaim(undefined, real), null, "no seed");

  // Find an empty cell in this sky and claim a Wonder there.
  let empty = null;
  for (let x = 1; x < 50 && !empty; x++) if (!wonderForCell("verify", x, 0)) empty = x;
  assert.ok(empty, "fixture: an empty cell exists");
  assert.equal(verifyWonderClaim("verify", { ...real, id: `won:${empty}:0` }), null, "empty cell");
});

test("validator: a verified Wonder is accepted at the SERVER's value, a forged one rejected", () => {
  const universe = { seed: "verify", discoveries: [], anomalies: [] };
  const real = claimFor("verify", 0, 0);
  const forged = { ...real, id: "won:0:0", objectClass: WONDER_KINDS.find((k) => k.id !== real.objectClass).id };

  const ok = prepareDiscoveries(universe, [{ ...real, research: 99999 }]);
  assert.equal(ok.accepted.length, 1);
  const d = ok.accepted[0];
  assert.equal(d.category, "wonder");
  assert.equal(d.rarity, "legendary");
  assert.equal(d.researchValue, wonderKind(real.objectClass).research, "client-reported value is ignored");

  const bad = prepareDiscoveries(universe, [forged]);
  assert.equal(bad.accepted.length, 0);
  assert.deepEqual(bad.rejected, ["won:0:0"]);
});

test("achievements: Wonder Hunter on the first kind, Seven Wonders on seven distinct kinds", () => {
  const withKinds = (n) => ({
    research: { classesDiscovered: ["Sb", "nebula", ...WONDER_KINDS.slice(0, n).map((k) => k.id)] },
  });
  assert.equal(evaluate(withKinds(0)).has("wonder-hunter"), false);
  assert.equal(evaluate(withKinds(1)).has("wonder-hunter"), true);
  assert.equal(evaluate(withKinds(6)).has("seven-wonders"), false);
  assert.equal(evaluate(withKinds(7)).has("seven-wonders"), true);
});
