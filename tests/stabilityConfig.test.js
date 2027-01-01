// tests/stabilityConfig.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const cfg = require("../utils/stabilityConfig");

test("core constants are present and sane", () => {
  assert.ok(cfg.STABILITY_DRAIN_PER_SEVERITY > 0);
  assert.ok(cfg.STABILITY_REGEN > 0);
  assert.ok(cfg.CRITICAL_THRESHOLD < cfg.CRISIS_CLEAR_THRESHOLD);
  assert.equal(cfg.CEILING_BASE + cfg.CEILING_SPAN, 1);
});

test("difficultyStability escalates harder tiers", () => {
  const b = cfg.difficultyStability("Beginner");
  const a = cfg.difficultyStability("Advanced");
  assert.ok(a.drainScale > b.drainScale);
  assert.ok(a.regenScale < b.regenScale);
  assert.ok(a.crisisWindow < b.crisisWindow);
  assert.deepEqual(cfg.difficultyStability("nonsense"), cfg.difficultyStability("Intermediate"));
});

// Tuned for travel-paced time with tests in the scratch balance harness:
// a 15-step-late warden on Intermediate dips to ~0.4 (civilizations at risk)
// without collapsing; Advanced's effective drain (0.003) is unchanged.
test("drain is tuned for the travel clock", () => {
  assert.equal(cfg.STABILITY_DRAIN_PER_SEVERITY, 0.002);
  assert.equal(cfg.difficultyStability("Advanced").drainScale, 1.5);
  assert.equal(cfg.difficultyStability("Intermediate").drainScale, 1.0);
  assert.equal(cfg.difficultyStability("Beginner").drainScale, 0.5);
});
