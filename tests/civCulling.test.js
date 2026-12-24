// tests/civCulling.test.js
//
// universe.civilizations is PRUNED - _cullCivilizations keeps only the 100
// most recent extinct - and the chronicle counts peoples met / lost / saved by
// filtering that array. So a long enough run quietly deleted people from the
// player's own history: exactly the bug that reported "anomalies contained: 0",
// one collection over.
//
// The fix banks each dropped civ's contribution into metrics at the cull site,
// which is what makes it safe: a civ is culled exactly once and is gone
// afterwards, so it can never be counted twice.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const PhysicsEngine = require("../utils/physicsEngine.js");
const { buildChronicle } = require("../utils/chronicle.js");

const universeWith = (civs) => ({
  currentState: {
    age: 1e10, galaxyCount: 1e6, starCount: 1e10,
    metallicity: 0.3, stabilityIndex: 1,
  },
  constants: { averageStarsPerGalaxy: 1e10, observableGalaxies: 2e11 },
  civilizations: civs,
  metrics: {},
  anomalies: [],
  significantEvents: [],
});

/** `count` extinct civs, oldest first, all met; the first `rescued` were saved. */
const extinctCivs = (count, { rescued = 0, met = true } = {}) =>
  Array.from({ length: count }, (_, i) => ({
    id: `c${i}`,
    extinct: true,
    observed: met,
    rescues: i < rescued ? 1 : 0,
    extinctionDate: new Date(2020, 0, 1 + i),
  }));

const cull = (uni) => {
  new PhysicsEngine(uni, { seed: "test" })._cullCivilizations();
  return uni;
};

test("a long run no longer loses peoples from its own history", () => {
  const uni = cull(universeWith(extinctCivs(130, { rescued: 10 })));

  assert.equal(uni.civilizations.length, 100, "the culler still bounds the array");
  assert.equal(uni.metrics.civilizationsMetCulled, 30, "the other 30 were banked");

  const c = buildChronicle(uni);
  assert.equal(c.civilizationsMet, 130, "every people met is still counted");
  assert.equal(c.civilizationsLost, 130);
  assert.equal(c.civilizationsRescued, 10, "including ones the culler deleted");
});

test("culling below the cap banks nothing and changes nothing", () => {
  const uni = cull(universeWith(extinctCivs(40, { rescued: 3 })));
  assert.equal(uni.civilizations.length, 40);
  assert.equal(uni.metrics.civilizationsMetCulled ?? 0, 0);

  const c = buildChronicle(uni);
  assert.equal(c.civilizationsMet, 40);
  assert.equal(c.civilizationsRescued, 3);
});

test("civs the player never met are not added to their story", () => {
  // "Met" must mean the same thing here as in buildChronicle: observed, or
  // moved by something the player did. A people that rose and fell unseen
  // isn't part of the warden's history and must not be banked as one.
  const uni = cull(universeWith(extinctCivs(130, { met: false })));
  assert.equal(uni.metrics.civilizationsMetCulled ?? 0, 0);
  assert.equal(buildChronicle(uni).civilizationsMet, 0);
});

test("a civ moved by the player counts even without being observed", () => {
  const civs = extinctCivs(130, { met: false });
  for (const c of civs) c.relationship = -20; // you angered them
  const uni = cull(universeWith(civs));
  assert.equal(uni.metrics.civilizationsMetCulled, 30);
  assert.equal(buildChronicle(uni).civilizationsMet, 130);
});

test("repeated culls never double-count", () => {
  // The safety property the whole approach rests on.
  const uni = universeWith(extinctCivs(130, { rescued: 10 }));
  cull(uni);
  cull(uni);
  cull(uni);
  assert.equal(uni.metrics.civilizationsMetCulled, 30, "still 30, not 90");
  assert.equal(buildChronicle(uni).civilizationsMet, 130);
});

test("living civilizations are never culled or banked", () => {
  const civs = [...extinctCivs(120), { id: "alive", observed: true }];
  const uni = cull(universeWith(civs));
  assert.ok(uni.civilizations.some((c) => c.id === "alive"), "the living stay");
  assert.equal(uni.metrics.civilizationsLostCulled, 20, "only the extinct are banked");
});
