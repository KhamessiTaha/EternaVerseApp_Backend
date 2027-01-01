// tests/anomalyRewards.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const COSMO = require("../utils/cosmologyConfig");
const { anomalyReward, applyReward, RP_BY_SEVERITY, DORMANT_REFILL } = require("../utils/anomalyRewards");

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

const universe = (over = {}) => ({
  currentState: { stabilityIndex: 0.5, stabilityCeiling: 1, entropy: 1e7, energyBudget: 0.5, ...over },
  research: { points: 0, totalEarned: 0 },
  metrics: { anomaliesResolved: 0, playerInterventions: 0 },
  anomalies: [],
});

test("constants are pinned", () => {
  assert.deepEqual(RP_BY_SEVERITY, [4, 9, 16, 26, 40]);
  assert.equal(DORMANT_REFILL, 0.1);
});

test("dormant severity 1 at grade B", () => {
  const r = anomalyReward({ severity: 1, awake: false, accuracy: 75 });
  assert.equal(r.reward, 4);
  near(r.stabilityBoost, 0.004);
  assert.equal(r.entropyReduction, 0);
  assert.equal(r.energyBoost, 0);
  assert.equal(r.performanceMultiplier, 1);
});

test("awake severity 5 at grade S", () => {
  const r = anomalyReward({ severity: 5, awake: true, accuracy: 96 });
  assert.equal(r.reward, 104);
  near(r.stabilityBoost, 0.52);
  near(r.entropyReduction, COSMO.ENTROPY_PER_RESOLVE * 5 * 2.6);
  near(r.energyBoost, 0.002 * 5 * 2.6);
});

test("multiplier scales everything", () => {
  const r = anomalyReward({ severity: 3, awake: true, accuracy: 75, multiplier: 1.5 });
  assert.equal(r.reward, 24);
  near(r.stabilityBoost, 0.04 * 3 * 1.5);
});

test("severity is clamped and floored", () => {
  assert.equal(anomalyReward({ severity: 9, awake: true, accuracy: 75 }).reward, 40);
  assert.equal(anomalyReward({ severity: 2.9, awake: true, accuracy: 75 }).reward, 9);
  assert.equal(anomalyReward({ severity: 0, awake: true, accuracy: 75 }).reward, 4);
});

test("stability clamps to the ceiling", () => {
  const u = universe({ stabilityIndex: 0.95, stabilityCeiling: 0.97 });
  applyReward(u, anomalyReward({ severity: 5, awake: true, accuracy: 96 }));
  assert.equal(u.currentState.stabilityIndex, 0.97);
});

test("every seal counts and pays research", () => {
  const u = universe();
  applyReward(u, anomalyReward({ severity: 2, awake: false, accuracy: 75 }));
  assert.equal(u.metrics.anomaliesResolved, 1);
  assert.equal(u.metrics.playerInterventions, 1);
  assert.equal(u.research.points, 9);
  assert.equal(u.research.totalEarned, 9);
  assert.equal(u.currentState.entropy, 1e7);
});

test("awake seals cut entropy and add energy", () => {
  const u = universe();
  const r = anomalyReward({ severity: 3, awake: true, accuracy: 75 });
  applyReward(u, r);
  near(u.currentState.entropy, 1e7 - r.entropyReduction);
  near(u.currentState.energyBudget, 0.5 + r.energyBoost);
});
