// tests/seededCivs.test.js
//
// The Life Comet opens the 4 Gyr gate for the peoples it creates: a seeded
// civilization grows, wars and petitions from the moment it exists, while
// NATURAL civilizations keep their realistic timeline (4 Gyr and a thousand
// life-bearing worlds) - and are never delayed by the seeded ones.
const test = require("node:test");
const assert = require("node:assert/strict");
const PhysicsEngine = require("../utils/physicsEngine");
const COSMO = require("../utils/cosmologyConfig");

const DT = COSMO.REFERENCE_DT;

function makeUniverse({ ageGyr, lifeBearing = 0, civs = [], civilizationCount = civs.length } = {}) {
  return {
    _id: { toString: () => "u-seeded" },
    seed: "seeded-seed",
    difficulty: "Intermediate",
    constants: {},
    initialConditions: { initialTemperature: 2.725 },
    currentState: {
      age: ageGyr * 1e9, stabilityIndex: 1, lifeBearingPlanetsCount: lifeBearing,
      civilizationCount, civilizationsCreated: civilizationCount,
    },
    metrics: {}, anomalies: [], civilizations: civs, significantEvents: [],
    activeWars: [], milestones: {}, legacies: [], discoveries: [],
    markModified() {},
  };
}

const seededCiv = (overrides = {}) => ({
  id: "civ_seed_1", type: "Type0", age: 0, developmentLevel: 0.5, technology: 1,
  stability: 0.8, population: 5e5, resourceDepletion: 0, warlikeness: 0.1,
  extinct: false, location: { x: 0, y: 0 }, observed: false, relationship: 0.6,
  home: { path: ["obj:0:0:1", "s:1:2:0"], planetId: "p:seeded-seed#sys#s:1:2:0:3", planetName: "Hearth b" },
  seeded: { at: new Date(), planetClass: "ocean", people: "sea-born" },
  ...overrides,
});

const natural = (uni) => uni.civilizations.filter((c) => !c.seeded);

test("a seeded civ at 0.5 Gyr gains technology over steps", () => {
  const uni = makeUniverse({ ageGyr: 0.5, civs: [seededCiv()] });
  const engine = new PhysicsEngine(uni);
  for (let i = 0; i < 20; i++) engine._manageCivilizations(0.5, DT);
  const civ = uni.civilizations.find((c) => c.seeded);
  assert.ok(civ.technology > 1, `technology grew (got ${civ.technology})`);
  assert.ok(civ.age > 0);
});

test("natural spawning still waits for 4 Gyr", () => {
  const uni = makeUniverse({ ageGyr: 0.5, lifeBearing: 5000, civs: [seededCiv()] });
  const engine = new PhysicsEngine(uni);
  for (let i = 0; i < 20; i++) engine._manageCivilizations(0.5, DT);
  assert.equal(natural(uni).length, 0);
});

test("seeded civs do not delay natural spawns", () => {
  // 4.5 Gyr: the natural schedule expects exactly one civilization.
  const a = makeUniverse({ ageGyr: 4.5, lifeBearing: 5000 });
  const b = makeUniverse({ ageGyr: 4.5, lifeBearing: 5000, civs: [seededCiv()] });
  new PhysicsEngine(a)._manageCivilizations(4.5, DT);
  new PhysicsEngine(b)._manageCivilizations(4.5, DT);
  assert.equal(a.civilizations.length, 1, "precondition: the schedule wants one");
  assert.equal(natural(b).length, natural(a).length);
});

test("a young universe with no civs is untouched", () => {
  const uni = makeUniverse({ ageGyr: 1 });
  const engine = new PhysicsEngine(uni);
  for (let i = 0; i < 10; i++) engine._manageCivilizations(1, DT);
  assert.equal(uni.civilizations.length, 0);
  assert.equal(uni.currentState.civilizationCount, 0);
});
