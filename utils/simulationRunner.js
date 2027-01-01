// utils/simulationRunner.js
//
// The core simulation pipeline: run N steps of physics, anomalies, stability,
// petitions and end conditions. Mutates the passed universe document (state,
// anomalies, events, timestamps, markModified flags) but never saves -
// persistence is the caller's job.
//
// Travel is the clock: the runner never decides how many steps are owed. The
// simulate route turns distance flown into steps (utils/travelClock.js) and
// passes them in; vessel-lost and the admin fast-forward pass forceSteps.
// Wall time alone advances nothing, so there is no catch-up and no offline
// mode - every step runs live, because the player was there and chose to fly.
const PhysicsEngine = require("./physicsEngine");
const AnomalyGenerator = require("./anomalyGenerator");
const EndConditions = require("./endConditions");
const { recordEvent } = require("./eventLog");
const { difficultyStability } = require("./stabilityConfig");
const { buildChronicle } = require("./chronicle");
const COSMO = require("./cosmologyConfig");
const { settleSurges } = require("./surges");



const { generatePetitions, expirePetitions } = require("./petitionSystem");

// Hard bound on forceSteps (admin fast-forward); travelled steps are already
// capped per call by travelConfig.MAX_STEPS_PER_CALL.
const MAX_FORCE_STEPS = 500;

// Difficulty configuration. Time steps and anomaly rates come from
// cosmologyConfig, which derives them all from one budget: ~400 steps from
// Big Bang to a Type III Ascension (~2-4h of active play). Don't tune these
// in isolation - change the target there and re-derive.
function difficultyOptions(difficulty) {
  const map = {
    Beginner: {
      timeStepYears: COSMO.TIME_STEP_YEARS.Beginner,
      anomalyProbabilityScale: COSMO.ANOMALY_PROBABILITY_SCALE.Beginner,
      maxAnomalyPerStep: 1,
      observableGalaxiesMultiplier: 0.7,
      difficultyModifier: 0.5,
      description: "Relaxed pace, fewer anomalies, forgiving physics"
    },
    Intermediate: {
      timeStepYears: COSMO.TIME_STEP_YEARS.Intermediate,
      anomalyProbabilityScale: COSMO.ANOMALY_PROBABILITY_SCALE.Intermediate,
      maxAnomalyPerStep: 3,
      observableGalaxiesMultiplier: 1.0,
      difficultyModifier: 1.0,
      description: "Balanced progression, moderate anomalies"
    },
    Advanced: {
      timeStepYears: COSMO.TIME_STEP_YEARS.Advanced,
      anomalyProbabilityScale: COSMO.ANOMALY_PROBABILITY_SCALE.Advanced,
      maxAnomalyPerStep: 5,
      observableGalaxiesMultiplier: 1.3,
      difficultyModifier: 2.0,
      description: "Fast-paced, frequent anomalies, challenging physics"
    }
  };
  return map[difficulty] || map.Intermediate;
}

/**
 * Simulation randomness must not replay the same sequence every request
 * (seeding from uni.seed alone did exactly that). Mixing in the universe's
 * current age keeps it deterministic for a given state while advancing the
 * sequence as the universe evolves.
 */
function simulationSeed(uni) {
  return `${uni.seed}:${uni.currentState?.age ?? 0}`;
}

/**
 * Run the full simulation pipeline for the given number of steps. Returns
 * { steps: 0 } when there are none; otherwise
 * { steps, createdAnomalies, Physics, AnomalyGen, EndChecker } so callers
 * can pull stats/warnings from the same engine instances that ran.
 *
 * options.steps: steps earned by travel (utils/travelClock.js).
 * options.forceSteps: run exactly this many steps (vessel-lost penalty, admin
 * fast-forward), clamped to 1..MAX_FORCE_STEPS.
 */
function advanceUniverse(uni, now = new Date(), options = {}) {
  const steps = options.forceSteps
    ? Math.max(1, Math.min(MAX_FORCE_STEPS, Math.floor(options.forceSteps)))
    : Math.max(0, Math.floor(Number.isFinite(options.steps) ? options.steps : 0));
  if (steps <= 0) {
    return { steps: 0, createdAnomalies: [] };
  }

  const diffOpts = difficultyOptions(uni.difficulty || "Intermediate");

  // Apply observableGalaxies multiplier
  if (!uni.constants) uni.constants = {};
  uni.constants.observableGalaxies = 2e11 * diffOpts.observableGalaxiesMultiplier;

  const playerPosition = uni.lastPlayerPosition || { x: 0, y: 0 };
  const stepSeed = simulationSeed(uni);

  const Physics = new PhysicsEngine(uni, {
    timeStepYears: diffOpts.timeStepYears,
    difficultyModifier: diffOpts.difficultyModifier,
    seed: stepSeed,
    playerPosition // civilization spawn locations, same convention as anomalies
  });

  const AnomalyGen = new AnomalyGenerator(uni, {
    anomalyProbabilityScale: diffOpts.anomalyProbabilityScale,
    maxAnomalyPerStep: diffOpts.maxAnomalyPerStep,
    difficultyModifier: diffOpts.difficultyModifier,
    seed: stepSeed,
    playerPosition,
    anomalyIdFactory: () => `${uni._id.toString()}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
  });

  const EndChecker = new EndConditions(uni, {
    difficultyModifier: diffOpts.difficultyModifier
  });

  const createdAnomalies = [];

  // Drop expired surge tears and reveal or cancel reserve ones before the
  // steps drain anything (utils/surges.js).
  settleSurges(uni, Date.now());

  const stab = difficultyStability(uni.difficulty || "Intermediate");
  EndChecker.options.crisisWindow = stab.crisisWindow;

  for (let i = 0; i < steps; i++) {
    Physics.simulateStep(); // expansion/structures/life + ceiling + metrics

    const newAnomalies = AnomalyGen.generateAnomalies();
    if (newAnomalies.length > 0) {
      for (const anomaly of newAnomalies) {
        AnomalyGen.applyAnomalyEffects(anomaly.effectsRaw);
        recordEvent(uni, {
          type: anomaly.type,
          description: anomaly.description,
          effects: anomaly.effectsRaw
        });
      }
      uni.anomalies.push(...newAnomalies);
      createdAnomalies.push(...newAnomalies);
    }

    // Neglected anomalies escalate and spread (replaces severity-decay)
    AnomalyGen.escalateAndSpread();

    // Reservoir drain/regen/crisis for this step's anomaly set
    Physics.applyStabilityDynamics({
      drainScale: stab.drainScale,
      regenScale: stab.regenScale
    });

    // Civilizations petition the player, and unanswered ones resolve the hard
    // way. Uses the persistent simStep so deadlines survive across calls.
    uni.simStep = (uni.simStep || 0) + 1;
    for (const ev of generatePetitions(uni, uni.simStep, () => Math.random())) {
      recordEvent(uni, { type: "civilization", description: `${ev.petition.civName} petitions the sky-vessel.`, effects: { civilizationId: ev.civId } });
    }
    for (const ev of expirePetitions(uni, uni.simStep, () => Math.random())) {
      recordEvent(uni, { type: "civilization", description: ev.description, effects: { civilizationId: ev.civId } });
    }

    EndChecker.options.stabilityHistory = Physics.getStabilityHistory();
    if (EndChecker.checkEndConditions()) {
      recordEvent(uni, {
        type: "universe_end",
        description: uni.endReason
      });
      // Write the record NOW, while the arrays still describe the universe
      // that just died. Civilizations and anomalies get culled as the sim
      // runs, so a summary taken later describes only the survivors.
      uni.chronicle = buildChronicle(uni, now);
      uni.markModified("chronicle");
      break;
    }
  }

  // Mark arrays as modified for Mongoose
  if (createdAnomalies.length > 0) uni.markModified("anomalies");
  if (uni.significantEvents.length > 0) uni.markModified("significantEvents");
  if (uni.civilizations.length > 0) uni.markModified("civilizations");
  uni.markModified("currentState");
  uni.markModified("metrics");
  // Mixed-type array: inner mutations (war scores) are invisible to
  // Mongoose without this
  if (typeof uni.markModified === "function") uni.markModified("activeWars");

  uni.lastModified = now;
  uni.lastSimulatedAt = now;

  return { steps, createdAnomalies, Physics, AnomalyGen, EndChecker };
}

module.exports = {
  difficultyOptions,
  simulationSeed,
  advanceUniverse
};
