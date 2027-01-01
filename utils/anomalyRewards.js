// utils/anomalyRewards.js
//
// What sealing an anomaly is worth. ONE rule for every anomaly, whatever its
// origin (spec: docs/superpowers/specs/2027-01-01-anomalies-design.md).
//
// Research scales with severity on a curve, so a severity-5 flare is worth a
// trip across the map. The stability refill is the old critical refill
// (0.040 per severity point); dormant anomalies refill a tenth of that, since
// they never drained anything. Only awake anomalies cut entropy and add energy.
// Every amount is scaled by the grade multiplier and the containment multiplier.
const STAB = require("./stabilityConfig");
const COSMO = require("./cosmologyConfig");
const { performanceMultiplier } = require("./gradeTiers");

const RP_BY_SEVERITY = [4, 9, 16, 26, 40];
const DORMANT_REFILL = 0.1;
const ENERGY_PER_SEVERITY = 0.002;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function anomalyReward({ severity, awake, accuracy, multiplier = 1 }) {
  const sev = clamp(Math.floor(Number(severity) || 1), 1, 5);
  const perf = performanceMultiplier(accuracy);
  const total = perf * multiplier;
  return {
    reward: Math.max(1, Math.round(RP_BY_SEVERITY[sev - 1] * total)),
    stabilityBoost: STAB.RESOLVE_REFILL_PER_SEVERITY * sev * total * (awake ? 1 : DORMANT_REFILL),
    entropyReduction: awake ? COSMO.ENTROPY_PER_RESOLVE * sev * total : 0,
    energyBoost: awake ? ENERGY_PER_SEVERITY * sev * total : 0,
    performanceMultiplier: perf,
  };
}

function applyReward(universe, result) {
  const cs = universe.currentState;
  const ceiling = cs.stabilityCeiling ?? 1;
  cs.stabilityIndex = clamp((cs.stabilityIndex ?? 0) + result.stabilityBoost, 0, ceiling);
  cs.entropy = Math.max(0, (cs.entropy ?? 0) - result.entropyReduction);
  cs.energyBudget = clamp((cs.energyBudget ?? 0) + result.energyBoost, 0, 1);

  if (!universe.research) universe.research = {};
  universe.research.points = (universe.research.points || 0) + result.reward;
  universe.research.totalEarned = (universe.research.totalEarned || 0) + result.reward;

  if (!universe.metrics) universe.metrics = {};
  const m = universe.metrics;
  m.playerInterventions = (m.playerInterventions || 0) + 1;
  m.anomaliesResolved = (m.anomaliesResolved || 0) + 1;
  const all = universe.anomalies || [];
  m.anomalyResolutionRate = all.length > 0 ? all.filter((a) => a.resolved).length / all.length : 0;
}

module.exports = { anomalyReward, applyReward, RP_BY_SEVERITY, DORMANT_REFILL };
