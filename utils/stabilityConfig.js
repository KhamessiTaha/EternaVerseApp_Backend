// utils/stabilityConfig.js
//
// Single source of truth for the stability-as-a-resource model. Every number
// that shapes drain / regen / crisis / escalation / offline behavior lives
// here so balance tuning is a one-file edit. Shared by physicsEngine,
// anomalyGenerator, endConditions and simulationRunner.

module.exports = {
  // Reservoir dynamics (per simulation step).
  //
  // DRAIN was 0.006, set when the anomaly spawn rate was (unknowingly) broken
  // and almost nothing was ever active. With spawning fixed (cosmologyConfig),
  // two live anomalies drained ~3%/step and collapsed a universe by step ~85 -
  // before life had even formed. At 0.0015, an ignored universe takes ~90-150
  // steps to bleed out: real pressure, survivable with attention.
  //
  // 0.002 since travel became the clock (2027-01-01). Steps now come ~5-12 s
  // of flight apart, and at 0.0015 being late was free: a warden who reached
  // every anomaly 15 steps late never dropped below 0.54 on Intermediate, so
  // a detour cost nothing. Now that warden dips to ~0.4, where civilizations
  // start to suffer (physicsEngine extinction risk below 0.5), without a
  // crisis; a prompt one stays above ~0.75.
  STABILITY_DRAIN_PER_SEVERITY: 0.002, // per active anomaly, per severity point
  STABILITY_REGEN: 0.010,               // toward the ceiling, when calm
  REGEN_ANOMALY_THRESHOLD: 2,           // regen while active anomalies <= this
  RESOLVE_REFILL_PER_SEVERITY: 0.040,  // instant on resolve, x grade x upgrade (persists)

  // Ceiling = CEILING_BASE + CEILING_SPAN * cosmologyHealth  (in [0.5, 1.0])
  CEILING_BASE: 0.50,
  CEILING_SPAN: 0.50,

  // Crisis
  CRITICAL_THRESHOLD: 0.15,       // enter CRITICAL below this
  CRISIS_CLEAR_THRESHOLD: 0.25,   // clear CRITICAL above this (hysteresis band)
  CRITICAL_DRAIN_MULTIPLIER: 1.5, // drain accelerates while critical (online)

  // Escalation / spread
  ESCALATION_STEP_THRESHOLD: 15,  // steps unresolved between +1 severity ticks
  SPREAD_SEVERITY_MIN: 4,         // only sev >= this can spawn neighbors
  SPREAD_CHANCE_PER_STEP: 0.02,   // per eligible anomaly, per step

  // Per-difficulty stability scaling. Higher tiers drain faster, regen
  // weaker, and collapse after fewer sustained-critical steps.
  difficultyStability(difficulty) {
    const map = {
      Beginner:     { drainScale: 0.5, regenScale: 1.5, crisisWindow: 20 },
      Intermediate: { drainScale: 1.0, regenScale: 1.0, crisisWindow: 12 },
      // 1.5 x 0.002 keeps Advanced's effective drain at the 0.003 it had.
      Advanced:     { drainScale: 1.5, regenScale: 0.6, crisisWindow: 6 },
    };
    return map[difficulty] || map.Intermediate;
  },
};
