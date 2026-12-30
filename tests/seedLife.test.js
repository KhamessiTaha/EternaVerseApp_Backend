// tests/seedLife.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { seedLife, SEED_COOLDOWN_MS } = require("../utils/seedLife");
const { civAttitude } = require("../utils/contactSystem");

const NOW = 5_000_000_000;

const makeUniverse = (overrides = {}) => ({
  seed: "abc",
  civilizations: [],
  metrics: {},
  currentState: { civilizationCount: 0, civilizationsCreated: 0, age: 0 },
  milestones: {},
  significantEvents: [],
  eventRewards: {},
  ...overrides,
});

const body = (overrides = {}) => ({
  galaxyId: "obj:0:0:1",
  starId: "s:1:2:0",
  planetId: "p:abc#sys#s:1:2:0:3",
  planetClass: "ocean",
  planetName: "Kepler-4821 c",
  galaxyX: 100,
  galaxyY: -50,
  ...overrides,
});

test("seeds a Type0 people that worships the player", () => {
  const u = makeUniverse();
  const r = seedLife(u, body(), { now: NOW });
  assert.equal(r.ok, true);
  const civ = r.civ;
  assert.equal(u.civilizations.length, 1);
  assert.equal(u.civilizations[0], civ);
  assert.equal(civ.type, "Type0");
  assert.equal(civAttitude(civ), "worship");
  assert.equal(civ.observed, false);
  assert.deepEqual(civ.home, {
    path: ["obj:0:0:1", "s:1:2:0"],
    planetId: "p:abc#sys#s:1:2:0:3",
    planetName: "Kepler-4821 c",
  });
  assert.deepEqual(civ.location, { x: 100, y: -50 });
  assert.equal(civ.seeded.planetClass, "ocean");
  assert.equal(civ.seeded.people, "sea-born");
  assert.equal(r.people, "sea-born");
});

test("ocean people draw from the ocean bands", () => {
  const low = seedLife(makeUniverse(), body(), { now: NOW, rand: () => 0 }).civ;
  assert.equal(low.warlikeness, 0.05);
  assert.equal(low.developmentLevel, 0.4);
  assert.equal(low.stability, 0.78);
  assert.equal(low.technology, 0);
  assert.equal(low.population, 100000);

  const high = seedLife(makeUniverse(), body(), { now: NOW, rand: () => 0.999 }).civ;
  assert.ok(high.warlikeness < 0.2);
  assert.ok(high.developmentLevel < 0.6);
  assert.ok(high.stability < 0.82);
  assert.ok(high.technology < 3);
  assert.ok(high.population < 1e6);
});

test("counts the seeding everywhere", () => {
  const u = makeUniverse();
  seedLife(u, body(), { now: NOW });
  assert.equal(u.metrics.worldsSeeded, 1);
  assert.equal(u.eventRewards.seedLife, NOW);
  assert.equal(u.currentState.civilizationCount, 1);
  assert.equal(u.currentState.civilizationsCreated, 1);
  assert.equal(u.milestones.firstCivilization, true);
  assert.equal(u.significantEvents.length, 1);
  assert.ok(u.significantEvents[0].description.includes("Kepler-4821 c"));
});

test("refuses a planet that is not a world of the named star", () => {
  const u = makeUniverse();
  const r = seedLife(u, body({ planetId: "p:abc#sys#s:9:9:0:3" }), { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.code, "shape");
  assert.equal(u.civilizations.length, 0);
});

test("refuses a planet index outside 0-9", () => {
  const r = seedLife(makeUniverse(), body({ planetId: "p:abc#sys#s:1:2:0:10" }), { now: NOW });
  assert.equal(r.code, "shape");
});

test("refuses a dead world", () => {
  for (const planetClass of ["gas", "lava", "barren"]) {
    const r = seedLife(makeUniverse(), body({ planetClass }), { now: NOW });
    assert.equal(r.ok, false);
    assert.equal(r.code, "class");
  }
});

test("refuses the fourth seeding", () => {
  const r = seedLife(makeUniverse({ metrics: { worldsSeeded: 3 } }), body(), { now: NOW });
  assert.equal(r.code, "cap");
  assert.equal(r.reason, "This universe can hold no more of your seeds");
});

test("refuses inside the cooldown and allows after it", () => {
  const inside = seedLife(makeUniverse({ eventRewards: { seedLife: NOW - (SEED_COOLDOWN_MS - 1) } }), body(), { now: NOW });
  assert.equal(inside.code, "cooldown");
  assert.equal(inside.cooldown, true);
  assert.equal(SEED_COOLDOWN_MS, 900000);

  const after = seedLife(makeUniverse({ eventRewards: { seedLife: NOW - SEED_COOLDOWN_MS } }), body(), { now: NOW });
  assert.equal(after.ok, true);
});

test("the first seeding has no cooldown", () => {
  const r = seedLife(makeUniverse(), body(), { now: 1000 });
  assert.equal(r.ok, true);
});

test("refuses a world seeded before, even if that people died", () => {
  const u = makeUniverse({
    civilizations: [{ id: "old", extinct: true, home: { planetId: body().planetId } }],
  });
  const r = seedLife(u, body(), { now: NOW });
  assert.equal(r.code, "seeded");
  assert.equal(r.reason, "Life already took hold there");
});

test("a refusal changes nothing", () => {
  const u = makeUniverse({ metrics: { worldsSeeded: 3 } });
  const before = structuredClone(u);
  seedLife(u, body(), { now: NOW });
  assert.deepEqual(u, before);
});
