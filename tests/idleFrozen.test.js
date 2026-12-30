// tests/idleFrozen.test.js
//
// Travel is the clock: wall time alone never advances a universe. Steps come
// only from distance flown (utils/travelClock.js), handed to the runner, and
// every one of them runs with live semantics - the player was there and
// chose to fly. (Replaces awayTime.test.js, which tested the wall-clock
// catch-up and its offline protections, both now gone.)
const test = require("node:test");
const assert = require("node:assert/strict");
const runner = require("../utils/simulationRunner");
const { advanceUniverse } = runner;

function makeUniverse(difficulty = "Intermediate") {
  return {
    _id: { toString: () => "u-idle" },
    seed: "idle-seed",
    difficulty,
    constants: {},
    initialConditions: { initialTemperature: 2.725 },
    currentState: {
      age: 0, _scaleFactor: 1, expansionRate: 67.4, temperature: 2.725,
      entropy: 0, stabilityIndex: 1, stabilityCeiling: 1, criticalSteps: 0,
      galaxyCount: 0, starCount: 0, blackHoleCount: 0,
      habitableSystemsCount: 0, lifeBearingPlanetsCount: 0,
      civilizationCount: 0, metallicity: 0, energyBudget: 1,
      cosmicPhase: "dark_ages", stellarGenerations: 0,
    },
    metrics: {}, anomalies: [], civilizations: [], significantEvents: [],
    activeWars: [], milestones: {}, legacies: [], discoveries: [],
    research: { points: 0, totalEarned: 0 },
    simStep: 0,
    markModified() {},
  };
}

const severe = (i) => ({
  id: `sev5-${i}`, type: "quantumFluctuation", category: "quantum",
  severity: 5, resolved: false, location: { x: 0, y: 0 }, stepsUnresolved: 0,
});

test("hours of wall time with no travel advance nothing", () => {
  const uni = makeUniverse();
  uni.lastSimulatedAt = new Date(Date.now() - 6 * 3600 * 1000);
  const ageBefore = uni.currentState.age;
  const res = advanceUniverse(uni, new Date());
  assert.equal(res.steps, 0);
  assert.equal(uni.currentState.age, ageBefore);
  assert.equal(uni.simStep, 0);
});

test("steps passed in are the steps run, all online", () => {
  const uni = makeUniverse();
  const res = advanceUniverse(uni, new Date(), { steps: 5 });
  assert.equal(res.steps, 5);
  assert.equal(uni.simStep, 5);
});

test("a critical universe can still collapse on travelled steps", () => {
  const uni = makeUniverse();
  advanceUniverse(uni, new Date(), { forceSteps: 60 });
  assert.notEqual(uni.status, "ended", "precondition: a fresh universe survives 60 steps");

  // Critical, and held there: three severity-5 tears (above the regen
  // threshold) that nobody seals. Offline semantics would floor this and
  // never arm the counter; travelled steps must not.
  uni.currentState.stabilityIndex = 0.10;
  uni.currentState.criticalSteps = 0;
  uni.anomalies.push(severe(1), severe(2), severe(3));

  for (let i = 0; i < 40 && uni.status !== "ended"; i++) {
    advanceUniverse(uni, new Date(), { steps: 1 });
  }
  assert.equal(uni.status, "ended");
  assert.equal(uni.endCondition, "instability-collapse");
});

test("the runner exports no wall-clock helpers", () => {
  assert.equal(runner.pendingSteps, undefined);
  assert.equal(runner.SECONDS_PER_STEP, undefined);
  assert.equal(runner.MAX_STEPS, undefined);
});
