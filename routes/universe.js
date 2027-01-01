const express = require("express");
const router = express.Router();
const verifyToken = require("../middleware/authMiddleware");
const PhysicsEngine = require("../utils/physicsEngine");
const AnomalyGenerator = require("../utils/anomalyGenerator");
const EndConditions = require("../utils/endConditions");
const MLPredictor = require("../utils/mlPredictor");
const Universe = require("../models/Universe");
const { recordEvent } = require("../utils/eventLog");
const { seedLife } = require("../utils/seedLife");
const { prepareDiscoveries } = require("../utils/discoveryValidator");
const { applyWarStrike } = require("../utils/warStrike");
const { applyBombardment } = require("../utils/bombardment");
const { shouldStageOpeningSiege, stageOpeningSiege } = require("../utils/openingSiege");
const { syncPantheon } = require("../utils/pantheon");
const { grantHarvest, MATERIAL_IDS } = require("../utils/materials");
const { spend } = require("../utils/recipes");
const { placeArtifact, recordWork } = require("../utils/artifacts");
const { normalizeCode, generateCode, codeForSeed } = require("../utils/seedCode");
const { buildRunEntry, rankRuns } = require("../utils/leaderboard");
const Run = require("../models/Run");
const { validatePurchase, CONTAINMENT_BONUS_PER_LEVEL } = require("../utils/upgradeCatalog");
const { doctrineModifiers, isValidDoctrine } = require("../utils/doctrineCatalog");
const { difficultyOptions, simulationSeed, advanceUniverse } = require("../utils/simulationRunner");
const { defaultTravel, parseTravelReport, creditTravel } = require("../utils/travelClock");
const { difficultyStability } = require("../utils/stabilityConfig");
const { applyContact, civDesignation } = require("../utils/contactSystem");
const { respondToPetition } = require("../utils/petitionSystem");
const requireAdmin = require("../middleware/adminMiddleware");
const { ensureMissions, claimMission } = require("../utils/missionSystem");
const { awardAchievements } = require("../utils/achievements");
const { resolveAnyAnomaly } = require("../utils/resolveAnomaly");
const { createSurge, settleSurges } = require("../utils/surges");
const { claimEventReward } = require("../utils/eventRewards");
const { recordDailyProgress } = require("../utils/dailySurvey");
const { newlyCompletedSets } = require("../utils/wonderSets");
const { buildEchoes, recordFallen } = require("../utils/echoes");
const { giveUpUniverse, menuSummary } = require("../utils/oneWorld");
const User = require("../models/User");

router.use(verifyToken);

/**
 * Load a universe by id and verify it belongs to the authenticated user.
 * Responds with 404 (and returns null) when missing OR owned by someone
 * else - deliberately the same status for both, so universe ids can't be
 * probed for existence.
 *
 * `select`, when provided, must include userId for the ownership check.
 */
async function findOwnedUniverse(req, res, { lean = false, select = null } = {}) {
  let query = Universe.findById(req.params.id);
  if (select) query = query.select(select);
  if (lean) query = query.lean();

  const uni = await query;

  if (!uni || uni.userId?.toString() !== req.user.id) {
    res.status(404).json({ ok: false, error: "Universe not found" });
    return null;
  }

  return uni;
}

// Same check as middleware/adminMiddleware.js, for routes that only change
// behaviour for admins instead of refusing everyone else.
async function isAdminUser(req) {
  try {
    const user = await User.findById(req.user.id).select("isAdmin").lean();
    return Boolean(user?.isAdmin);
  } catch {
    return false;
  }
}

/**
 * Count server-accepted events toward the player's Daily Survey and pay any
 * completed task into THIS universe (mutates uni; the caller saves it).
 * Returns the client payload, or undefined.
 *
 * Non-fatal: a failure here must never cost the player the discovery or
 * resolution that triggered it.
 */
async function countDaily(req, uni, events) {
  try {
    const out = await recordDailyProgress(User, req.user.id, uni.seed, events);
    if (!out) return undefined;
    if (out.reward > 0) {
      if (!uni.research) uni.research = {};
      uni.research.points = (uni.research.points || 0) + out.reward;
      uni.research.totalEarned = (uni.research.totalEarned || 0) + out.reward;
      const titles = out.newlyDone.map((i) => out.view.tasks[i].title).join(", ");
      recordEvent(uni, {
        type: "mission",
        description: out.completedNow
          ? `Daily Survey complete - day ${out.view.streak} streak (+${out.reward} RP)`
          : `Daily Survey: ${titles} (+${out.reward} RP)`,
        effects: { daily: out.view.day, reward: out.reward, streak: out.view.streak },
      });
      uni.markModified("research");
      uni.markModified("significantEvents");
    }
    return {
      ...out.view,
      newlyDone: out.newlyDone,
      completedNow: out.completedNow,
      reward: out.reward,
      bonusPaid: out.bonus,
    };
  } catch (err) {
    console.error("Daily survey update failed (non-fatal):", err.message);
    return undefined;
  }
}

/**
 * Put a finished universe on its seed's board.
 *
 * Non-fatal and idempotent: the unique index on universeId means a duplicate
 * insert throws E11000, which is the correct outcome and not an error worth
 * failing a simulation tick over.
 */
async function recordRun(userId, universe) {
  try {
    const user = await User.findById(userId).select("username");
    const entry = buildRunEntry(universe, user);
    if (!entry) return; // no chronicle, or a code that can't rebuild it
    await Run.create(entry);
    console.log(`🏆 Run recorded on ${entry.shareCode}: ${entry.ascensions} ascensions, ${entry.rescued} saved`);
  } catch (err) {
    if (err?.code !== 11000) console.error("Run record failed (non-fatal):", err.message);
  }
}

/**
 * Everything that happens once when a universe ends: its run goes on its
 * seed's board, and the account remembers it fell (the source of "elegy"
 * echoes in later universes - utils/echoes.js). Both non-fatal and both
 * idempotent, so calling this from every path that can end a universe is safe.
 */
async function recordUniverseEnd(userId, universe) {
  await recordRun(userId, universe);
  try {
    const user = await User.findById(userId).select("fallen");
    if (!user) return;
    const { fallen, added } = recordFallen(user.fallen || [], universe);
    if (!added) return;
    user.fallen = fallen;
    await user.save();
  } catch (err) {
    console.error("Fallen record failed (non-fatal):", err.message);
  }
}

/**
 * The echoes this universe should hold, from the account as it is now.
 * Throws on a database failure - callers decide whether that's fatal.
 */
async function accountEchoes(userId, universe) {
  const account = await User.findById(userId).select("pantheon works fallen").lean();
  return buildEchoes(universe.seed, account || {}, universe._id);
}

/**
 * Copy any newly-ascended species from this universe into the player's
 * account-wide pantheon. Returns the entries added (usually none - this runs
 * on every tick), so the caller can announce them.
 *
 * Deliberately non-fatal: a failure here must never cost the player their
 * simulation tick. The next tick re-syncs, because the source of truth is
 * still universe.legacies.
 */
async function syncUserPantheon(userId, universe) {
  try {
    if (!(universe.legacies || []).length) return [];
    const user = await User.findById(userId).select("pantheon");
    if (!user) return [];

    const { pantheon, added } = syncPantheon(universe, user.pantheon || []);
    if (!added.length) return [];

    user.pantheon = pantheon;
    await user.save();
    return added;
  } catch (err) {
    console.error("Pantheon sync failed (non-fatal):", err.message);
    return [];
  }
}

/**
 * The board for one seed: same cosmos, different wardens.
 *
 * Deliberately NOT scoped to the requesting user - the whole point is seeing
 * what other people did with the universe you're in. It exposes only a
 * username and six figures per row.
 *
 * Placed above `/:id` so "leaderboard" is never read as a universe id.
 */
router.get("/leaderboard/:code", async (req, res) => {
  try {
    const code = normalizeCode(req.params.code);
    if (!code) return res.status(400).json({ ok: false, error: "Not a universe code" });

    const rows = await Run.find({ shareCode: code })
      .sort({ ascensions: -1, rescued: -1, finalAgeGyr: -1, endedAt: 1 })
      .limit(50)
      .lean();

    const board = rankRuns(rows).map((r, i) => ({
      place: i + 1,
      username: r.username,
      universeName: r.universeName,
      difficulty: r.difficulty,
      ascensions: r.ascensions,
      rescued: r.rescued,
      finalAgeGyr: r.finalAgeGyr,
      endCondition: r.endCondition,
      endedAt: r.endedAt,
      // So the client can highlight the player's own row without exposing ids.
      isYou: r.userId === req.user.id,
      universeId: r.universeId,
    }));

    return res.json({ ok: true, code, board });
  } catch (err) {
    console.error("Leaderboard error:", err);
    return res.status(500).json({ ok: false, error: "Failed to load the board" });
  }
});

// The main menu's view of the account: its one universe (or null) in a light
// form, and the universes the Warden remembers. Above `/:id` so "current" is
// never read as an id.
router.get("/current", async (req, res) => {
  try {
    const [uni, user] = await Promise.all([
      Universe.findOne({ userId: req.user.id }).select("-anomalies -significantEvents"),
      User.findById(req.user.id).select("fallen").lean(),
    ]);
    return res.json({ ok: true, universe: menuSummary(uni), fallen: user?.fallen || [] });
  } catch (err) {
    console.error("Current universe error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

const EXISTS = { ok: false, code: "exists", error: "You already have a universe" };

// Get all universes
router.get("/", async (req, res) => {
  try {
    const universes = await Universe.find({userId: req.user.id})
      .select('-anomalies -significantEvents -civilizations')
      .lean();
    
    return res.json({ ok: true, universes });
  } catch (err) {
    console.error("Get universes error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Create a new universe
router.post("/", async (req, res) => {
  try {
    const { name, seed, difficulty, constants, initialConditions } = req.body;

    // One world at a time: a universe - running, or ended and not yet
    // erased - blocks a new one. The unique index on userId catches a create
    // racing this check (below).
    if (await Universe.exists({ userId: req.user.id })) {
      return res.status(409).json(EXISTS);
    }

    const validDifficulties = ["Beginner", "Intermediate", "Advanced"];
    const selectedDifficulty = validDifficulties.includes(difficulty) ? difficulty : "Beginner";

    const universeConstants = {
      H0_km_s_Mpc: 67.4,
      speedOfLight: 2.99792458e8,
      gravitationalConstant: 6.6743e-11,
      darkMatterDensity: 0.26,
      darkEnergyDensity: 0.69,
      matterDensity: 0.05,
      observableGalaxies: 2e11,
      averageStarsPerGalaxy: 1e10,
      planckTemperature: 1.417e32,
      ...constants
    };

    // Share codes: the seed a player can read out loud and hand to someone
    // else. `shareCode` from the client (someone playing a friend's universe)
    // wins; otherwise a fresh code is generated and used AS the seed, so every
    // universe made from here on is perfectly reproducible from its code.
    // A raw `seed` is still honoured for existing tooling.
    const requested = normalizeCode(req.body.shareCode);
    if (req.body.shareCode && !requested) {
      return res.status(400).json({ ok: false, error: "That doesn't look like a universe code" });
    }

    const uni = new Universe({
      userId: req.user.id,
      name: name || `Universe-${Date.now()}`,
      seed: requested || seed || generateCode(),
      difficulty: selectedDifficulty,
      constants: universeConstants,
      initialConditions: {
        initialTemperature: initialConditions?.initialTemperature ?? 2.725
      }
    });

    // Hybrid Genesis (Coherent Cosmos): a new universe begins ~1.2 Gyr after
    // the Big Bang - the galaxy-formation era - rather than an empty dark-ages
    // void. This makes the very first frame coherent with the render (which is
    // now driven by these numbers) and always explorable: proto-galaxies are
    // condensing and the first stars are alight, with counts the physics engine
    // then grows forward from. Metallicity is authentically low this early.
    uni.currentState = {
      age: 1.2e9,
      _scaleFactor: 1.0,
      expansionRate: universeConstants.H0_km_s_Mpc,
      temperature: initialConditions?.initialTemperature ?? 2.725,
      entropy: 0,
      stabilityIndex: 1.0,
      cosmicPhase: "galaxy_formation",
      galaxyCount: 1.0e6,
      starCount: 1.0e10,
      blackHoleCount: 5.0e3,
      metallicity: 0.04,
      habitableSystemsCount: 0,
      lifeBearingPlanetsCount: 0,
      civilizationCount: 0
    };

    uni.metrics = {
      playerInterventions: 0,
      anomalyResolutionRate: 0,
      stabilityScore: 1.0,
      complexityIndex: 0,
      lifePotentialIndex: 0
    };

    uni.lastModified = new Date();

    // Every universe starts with a full objective board
    ensureMissions(uni);

    // What the player's earlier universes leave in this one. A failure here
    // must not cost them the universe: leave it unseeded and the first load
    // tries again.
    try {
      uni.echoes = await accountEchoes(req.user.id, uni);
      uni.echoesSeeded = true;
    } catch (err) {
      console.error("Echo seeding failed (non-fatal):", err.message);
    }

    await uni.save();

    console.log(`✅ Created universe: ${uni.name} [${selectedDifficulty}]`);
    
    return res.status(201).json({ ok: true, universe: uni });
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json(EXISTS);
    console.error("Create universe error:", err);
    return res.status(500).json({ ok: false, error: "Failed to create universe" });
  }
});

// Get universe by ID
router.get("/:id", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res, { lean: true });
    if (!uni) return;

    // Universes made before echoes existed get theirs the first time they
    // load: the player's past catches up with them. Conditional on still
    // being unseeded, so two tabs loading at once can't both write.
    if (!uni.echoesSeeded) {
      try {
        const echoes = await accountEchoes(req.user.id, uni);
        await Universe.updateOne(
          { _id: uni._id, echoesSeeded: { $ne: true } },
          { $set: { echoes, echoesSeeded: true } }
        );
        uni.echoes = echoes;
        uni.echoesSeeded = true;
      } catch (err) {
        console.error("Echo backfill failed (non-fatal):", err.message);
      }
    }

    return res.json({ ok: true, universe: uni });
  } catch (err) {
    console.error("Get universe error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Concurrent-writer conflict: another request (a second tab, a vessel-lost,
// a discovery) saved this universe between our load and save, so Mongoose's
// version check rejects our stale write ("No matching document found for
// id..."). Hand back the fresh state instead of a 500 - our report is not
// lost, because the client's odometer is cumulative and the next report
// claims it again. Returns null when this was not a version conflict.
async function freshAfterConflict(saveErr, uni, req) {
  const isVersionConflict =
    saveErr.name === "VersionError" || /No matching document found/i.test(saveErr.message);
  if (!isVersionConflict) return null;
  const fresh = await Universe.findById(uni._id).lean();
  if (!fresh || fresh.userId?.toString() !== req.user.id) return null;
  console.log(`↩️ Simulate save superseded by concurrent writer for ${fresh.name} - returning fresh state`);
  return fresh;
}

// Travel is the clock: advance the universe by the distance the player has
// flown since their last report (utils/travelClock.js) - 3,000 u of galactic
// flight is one step. No report, or no new distance, advances nothing: an
// idle universe is frozen. The pipeline lives in utils/simulationRunner.js.
router.post("/:id/simulate", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({
        ok: false,
        error: "Universe already ended",
        endCondition: uni.endCondition,
        endReason: uni.endReason
      });
    }

    // Player position drives where anomalies spawn - persist whatever the
    // client last reported, and fall back to that if this call doesn't send
    // one.
    const incomingPosition = req.body.playerPosition;
    if (
      incomingPosition &&
      typeof incomingPosition.x === "number" &&
      typeof incomingPosition.y === "number"
    ) {
      uni.lastPlayerPosition = { x: incomingPosition.x, y: incomingPosition.y };
    }

    const now = new Date();
    // A malformed or missing report is ignored (0 steps), never a 500 - an
    // old cached client that sends no travel simply sees a frozen universe.
    const report = parseTravelReport(req.body.travel);
    const credit = report ? creditTravel(uni, report, now) : { steps: 0 };
    if (report) uni.markModified("travel");
    const result = advanceUniverse(uni, now, { steps: credit.steps });

    if (result.steps === 0) {
      // Not a full step's distance yet - no physics/anomalies/predictions.
      // The mileage anchor still moved, so a report is saved.
      const zeroStep = (doc, extra = {}) => {
        const Physics = new PhysicsEngine(doc, { seed: simulationSeed(doc) });
        return res.json({
          ok: true,
          steps: 0,
          skipped: true,
          ...extra,
          travel: doc.travel ?? null,
          stats: Physics.getStatistics(),
          createdAnomalies: [],
          hasEnded: doc.status === "ended",
          endCondition: doc.endCondition,
          endReason: doc.endReason,
          universe: doc
        });
      };
      if (report) {
        try {
          await uni.save();
        } catch (saveErr) {
          const fresh = await freshAfterConflict(saveErr, uni, req);
          if (fresh) return zeroStep(fresh, { concurrent: true });
          throw saveErr;
        }
      }
      return zeroStep(uni);
    }

    // Top up the objective board (covers universes created before missions
    // existed, and templates that only became eligible as the sim evolved)
    if (ensureMissions(uni) > 0) {
      uni.markModified("missions");
    }

    // The scripted first siege: a star-faring power falls on a young world
    // near the player, once, after they've met their first civilization. The
    // simulation wouldn't produce a Type II for ~200 more steps, so without
    // this a first session never sees fleet combat at all.
    if (shouldStageOpeningSiege(uni)) {
      const siegeEngine = new PhysicsEngine(uni, {
        seed: `${uni.seed}:opening-siege`,
        playerPosition: uni.lastPlayerPosition,
        // Next door, so the Locator's guidance is a short trip
        civSpawnRange: { min: 1, max: 2 },
      });
      // Take only civs this call actually created - promoting a pre-existing
      // one would rewrite a people the player has already met.
      const before = uni.civilizations.length;
      siegeEngine._spawnCivilizations(2, (uni.currentState?.age || 0) / 1e9);
      const staged = stageOpeningSiege(uni, uni.civilizations.slice(before), now);

      if (staged) {
        uni.currentState.civilizationCount = (uni.currentState.civilizationCount || 0) + 2;
        uni.currentState.civilizationsCreated = (uni.currentState.civilizationsCreated || 0) + 2;
        recordEvent(uni, {
          type: "war",
          description: staged.message,
          effects: {
            outcome: "outbreak",
            a: staged.defender.id,
            b: staged.attacker.id,
            scripted: true,
          },
        });
        uni.markModified("civilizations");
        uni.markModified("currentState");
        uni.markModified("activeWars");
      }
    }

    // An ascension is recorded on the universe it happened in, which means it
    // would die with that universe. Copy it up to the account so it outlives
    // the cosmos that produced it (utils/pantheon.js).
    const ascended = await syncUserPantheon(req.user.id, uni);

    // ML predictions (after simulation)
    const predictions = new MLPredictor(uni).generatePredictions();

    // Save with error handling
    try {
      await uni.save();
    } catch (saveErr) {
      const fresh = await freshAfterConflict(saveErr, uni, req);
      if (fresh) {
        const Physics = new PhysicsEngine(fresh, { seed: simulationSeed(fresh) });
        return res.json({
          ok: true,
          steps: 0,
          skipped: true,
          concurrent: true,
          travel: fresh.travel ?? null,
          stats: Physics.getStatistics(),
          createdAnomalies: [],
          hasEnded: fresh.status === "ended",
          endCondition: fresh.endCondition,
          endReason: fresh.endReason,
          universe: fresh
        });
      }

      console.error("Save error:", saveErr);
      return res.status(500).json({
        ok: false,
        error: "Failed to save simulation state",
        details: saveErr.message
      });
    }

    const stats = result.Physics.getStatistics();
    const anomalyStats = result.AnomalyGen.getAnomalyStats();
    const endStatus = result.EndChecker.getEndConditionStatus();
    const warnings = result.EndChecker.getWarnings();

    console.log(
      `🎮 Simulated ${result.steps} steps | ` +
      `Age: ${stats.ageGyr} Gyr | ` +
      `Stability: ${stats.stability} | ` +
      `Anomalies: ${anomalyStats.active}/${anomalyStats.total}`
    );

    if (uni.status === "ended") {
      console.log(`🌑 Universe ended: ${uni.endCondition} - ${uni.endReason}`);
      // The chronicle was frozen inside advanceUniverse; this puts it on the
      // board for its seed, so the next person to play this code has someone
      // to beat - and the account remembers it, to echo in the next universe.
      await recordUniverseEnd(req.user.id, uni);
    }

    const newAchievements = await awardAchievements(User, req.user.id, uni);

    return res.json({
      ok: true,
      steps: result.steps,
      travel: uni.travel ?? null,
      stats,
      anomalyStats,
      endStatus,
      warnings,
      predictions,
      createdAnomalies: result.createdAnomalies,
      hasEnded: uni.status === "ended",
      endCondition: uni.endCondition,
      endReason: uni.endReason,
      newAchievements,
      // Species that joined the account-wide pantheon on this tick - almost
      // always empty, and the biggest thing in the game when it isn't.
      ascended,
      universe: uni
    });
  } catch (err) {
    console.error("Simulate error:", err);
    return res.status(500).json({
      ok: false,
      error: err.message || "Simulation error"
    });
  }
});

// Vessel lost: the death penalty (the game's fail state). Losing your ship is
// no longer free - the universe DRIFTS while you recover: a direct stability
// hit plus a forced time-skip that runs real physics (civs age, anomalies may
// spawn, the reservoir drains). Death now means losing ground in the collapse
// you're fighting, and enough deaths in a crisis can tip the universe over.
const DEATH_PENALTY = {
  Beginner:     { stability: 0.04, steps: 1 },
  Intermediate: { stability: 0.06, steps: 2 },
  Advanced:     { stability: 0.09, steps: 3 },
};

router.post("/:id/vessel-lost", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;
    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe already ended" });
    }

    const difficulty = uni.difficulty || "Intermediate";
    const pen = DEATH_PENALTY[difficulty] || DEATH_PENALTY.Intermediate;

    if (!uni.currentState) uni.currentState = {};
    const before = uni.currentState.stabilityIndex ?? 1;
    // Direct hit first, so the forced steps run from the weakened state and can
    // actually push a fragile universe past collapse.
    uni.currentState.stabilityIndex = Math.max(0, before - pen.stability);
    // Erode the recovery reservoir's ceiling too, so it can't instantly heal
    // the wound back (mirrors how sustained damage caps regen).
    if (typeof uni.currentState.stabilityCeiling === "number") {
      uni.currentState.stabilityCeiling = Math.max(0, uni.currentState.stabilityCeiling - pen.stability);
    }

    const ageBefore = uni.currentState.age || 0;
    const now = new Date();
    const result = advanceUniverse(uni, now, { forceSteps: pen.steps });
    const yearsSkipped = (uni.currentState.age || 0) - ageBefore;
    const stabilityDelta = (uni.currentState.stabilityIndex ?? 0) - before;

    uni.metrics = uni.metrics || {};
    uni.metrics.deaths = (uni.metrics.deaths || 0) + 1;
    uni.markModified("metrics");

    // The ship respawns at the origin: move the mileage anchor there and bump
    // the epoch, so a position report already in flight from the old life is
    // credited its distance but can't drag the anchor back (travelClock.js).
    const travel = uni.travel ?? defaultTravel(uni, now);
    uni.travel = { ...travel, position: { x: 0, y: 0 }, epoch: (travel.epoch ?? 0) + 1 };
    uni.markModified("travel");

    recordEvent(uni, {
      type: "milestone",
      description: `Vessel lost. The universe drifted ${(yearsSkipped / 1e6).toFixed(0)} Myr while you recovered — stability ${(stabilityDelta * 100).toFixed(1)}%.`,
      effects: { death: true, stabilityDelta, yearsSkipped },
    });

    await uni.save();

    // The drift can push a fragile universe over the edge. That end counts
    // exactly like one reached by simulating: board + fallen record.
    if (uni.status === "ended") await recordUniverseEnd(req.user.id, uni);

    return res.json({
      ok: true,
      universe: uni,
      penalty: {
        stabilityDelta,
        yearsSkipped,
        deaths: uni.metrics.deaths,
        hasEnded: uni.status === "ended",
        endReason: uni.endReason,
      },
    });
  } catch (err) {
    console.error("Vessel-lost error:", err);
    return res.status(500).json({ ok: false, error: err.message || "Death penalty error" });
  }
});

// Let a universe go: it ends now, through the same record a natural end
// writes - the chronicle, the fallen list (the Warden remembers it). A given-up
// run never reaches its seed's board (utils/leaderboard.js). Idempotent: a
// retry on an ended universe just returns it.
router.post("/:id/give-up", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (giveUpUniverse(uni, new Date())) {
      await uni.save();
      await recordUniverseEnd(req.user.id, uni);
      try {
        await awardAchievements(User, req.user.id, uni);
      } catch (err) {
        console.error("Achievements after give-up failed (non-fatal):", err.message);
      }
    }

    return res.json({ ok: true, universe: uni });
  } catch (err) {
    console.error("Give up error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Erase a universe. Only an ended one: a running universe is given up first,
// so it always gets its end card and its place in the Warden's memory.
router.delete("/:id", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;
    if (uni.status !== "ended") {
      return res.status(409).json({ ok: false, code: "running", error: "End it first" });
    }

    await uni.deleteOne();

    console.log(`🗑️ Deleted universe: ${uni.name}`);

    return res.json({ ok: true, message: "Universe deleted successfully" });
  } catch (err) {
    console.error("Delete universe error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Seal any anomaly: field, First Light, flare or surge tear. One route, one
// reward rule, verified server-side (utils/resolveAnomaly.js). Accuracy comes
// from the minigame's grade and is clamped there; the containment multiplier
// comes from the universe's persisted upgrades and doctrine, never the client.
router.post("/:id/resolve-anomaly", async (req, res) => {
  try {
    const { anomalyId, accuracy } = req.body;

    if (!anomalyId) {
      return res.status(400).json({ ok: false, error: "anomalyId required" });
    }

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({
        ok: false,
        error: "Cannot resolve anomalies in ended universe"
      });
    }

    const now = Date.now();
    settleSurges(uni, now);

    const containmentMultiplier =
      (1 + (uni.upgrades?.containment || 0) * CONTAINMENT_BONUS_PER_LEVEL) *
      doctrineModifiers(uni.doctrine).containment;
    const result = resolveAnyAnomaly(uni, { anomalyId, accuracy, multiplier: containmentMultiplier, now });

    if (!result.ok) {
      // Settling may have dropped expired tears; keep that even on a refusal.
      uni.markModified("anomalies");
      await uni.save();
      return res.status(result.status).json({ ok: false, error: result.reason, duplicate: !!result.duplicate });
    }

    // Only awake anomalies make the chronicle; field seals are routine.
    if (result.anomaly.awake) {
      const precisionNote = result.accuracy !== null ? ` at ${result.accuracy.toFixed(0)}% precision` : "";
      recordEvent(uni, {
        type: "anomaly_resolved",
        description: `Resolved ${result.anomaly.type} anomaly (severity ${result.anomaly.severity})${precisionNote}`,
        effects: {
          anomalyId,
          category: result.anomaly.category,
          severityResolved: result.anomaly.severity,
          stabilityBoost: result.stabilityBoost,
          entropyReduction: result.entropyReduction,
          performanceMultiplier: result.performanceMultiplier,
          accuracy: result.accuracy
        }
      });
    }

    const daily = await countDaily(req, uni, [{ kind: "containment" }]);

    uni.markModified("anomalies");
    uni.markModified("sealedField");
    uni.markModified("currentState");
    uni.markModified("metrics");
    uni.markModified("research");
    uni.markModified("significantEvents");
    uni.lastModified = new Date();
    await uni.save();

    const newAchievements = await awardAchievements(User, req.user.id, uni);

    const Physics = new PhysicsEngine(uni, { seed: uni.seed });
    const stats = Physics.getStatistics();

    return res.json({
      ok: true,
      anomalyId,
      anomaly: result.anomaly,
      stabilityBoost: result.stabilityBoost,
      entropyReduction: result.entropyReduction,
      reward: result.reward,
      performanceMultiplier: result.performanceMultiplier,
      accuracy: result.accuracy,
      newAchievements,
      universe: uni,
      stats,
      daily
    });
  } catch (err) {
    console.error("Resolve anomaly error:", err);
    return res.status(500).json({
      ok: false,
      error: err.message || "Failed to resolve anomaly"
    });
  }
});

// Open a surge: a ring of awake tears around the player (utils/surges.js).
// One surge at a time, at least a minute apart. A Cascade Failure situation
// ("cascade") skips the gap; so does the dev console, for admins only.
router.post("/:id/surge", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe already ended" });
    }

    const x = Number(req.body?.x);
    const y = Number(req.body?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return res.status(400).json({ ok: false, error: "x and y required" });
    }
    const count = req.body?.count === undefined ? undefined : Number(req.body.count);
    const reason = req.body?.reason;
    const bypassGap = reason === "cascade" || (reason === "dev" && (await isAdminUser(req)));

    const now = Date.now();
    settleSurges(uni, now);
    const result = createSurge(uni, {
      x, y,
      count: Number.isFinite(count) ? count : undefined,
      now,
      bypassGap,
      idFactory: () => `${uni._id.toString()}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
    });

    uni.markModified("anomalies");
    if (!result.ok) {
      await uni.save();
      return res.status(result.status).json({ ok: false, error: result.reason });
    }

    uni.lastModified = new Date();
    await uni.save();
    return res.json({ ok: true, surgeId: result.surgeId, tears: result.tears, universe: uni });
  } catch (err) {
    console.error("Surge error:", err);
    return res.status(500).json({ ok: false, error: "Surge failed" });
  }
});

// Record scan discoveries. Duplicates/rejections are NOT errors (200):
// clients retry after lost acks and the server must stay idempotent.
// Research value is computed server-side (utils/researchValues.js) - the
// client only reports WHAT was scanned, never what it is worth.
const MAX_DISCOVERIES_PER_BATCH = 20;
const MAX_DISCOVERIES_STORED = 1000;

router.post("/:id/discoveries", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const raw = Array.isArray(req.body.discoveries)
      ? req.body.discoveries.slice(0, MAX_DISCOVERIES_PER_BATCH)
      : [];

    const { accepted, duplicates, rejected } = prepareDiscoveries(uni, raw);
    let daily;
    let wonderSets = [];

    if (accepted.length > 0) {
      // Only NEW, validated discoveries count toward the Daily Survey.
      daily = await countDaily(req, uni, accepted.map((d) => ({ kind: "discovery", discovery: d })));

      uni.discoveries.push(...accepted);
      // Evict oldest past the cap; counters below survive eviction.
      if (uni.discoveries.length > MAX_DISCOVERIES_STORED) {
        uni.discoveries.splice(0, uni.discoveries.length - MAX_DISCOVERIES_STORED);
      }

      // Survey-streak bonus: the client reports its scan-chain multiplier; the
      // server clamps it to the legitimate ceiling (+60%) so a tampered payload
      // can never do better than a perfect streak would.
      const streakMult = Math.min(1.6, Math.max(1, ...raw.map((r) => Number(r?.surveyMult) || 1)));
      // Classify-before-scan bonus: the client reports whether the player
      // correctly called a galaxy's Hubble class from its rendered shape,
      // clamped the same way. Verifying it server-side would mean regenerating
      // procedural world objects here, which is a far larger change - so this
      // trusts the report and caps what a lie can buy.
      //
      // The ceiling is 2.4, not 1.5, because HARD SPECIMENS pay that much: an
      // edge-on disk is asked even of a certified warden and is worth the extra
      // (client classifyModel.HARD_MULT). A lie can therefore buy 2.4 rather
      // than 1.5 - still bounded, and still only on objects the client had to
      // have actually scanned. Combined ceiling: 1.6 x 2.4 = 3.84.
      const CLASSIFY_CEILING = 2.4;
      const classifyMult = Math.min(CLASSIFY_CEILING, Math.max(1, ...raw.map((r) => Number(r?.classifyMult) || 1)));
      const base = accepted.reduce((sum, d) => sum + d.researchValue, 0);
      const earned = Math.round(base * streakMult * classifyMult);
      if (!uni.research) uni.research = {};
      uni.research.points = (uni.research.points || 0) + earned;
      uni.research.totalEarned = (uni.research.totalEarned || 0) + earned;
      uni.research.discoveryCount = (uni.research.discoveryCount || 0) + accepted.length;
      if (!Array.isArray(uni.research.classesDiscovered)) uni.research.classesDiscovered = [];
      const classesBefore = [...uni.research.classesDiscovered];
      for (const d of accepted) {
        // An echo's kind (ascendant/remnant/elegy) isn't an object class to
        // collect - it's a memory. Keep it out of the class list.
        if (d.category === "echo") continue;
        if (!uni.research.classesDiscovered.includes(d.objectClass)) {
          uni.research.classesDiscovered.push(d.objectClass);
        }
      }

      // Wonder sets (utils/wonderSets.js): a set pays once, the batch that
      // completes it. Not multiplied by streak/classify - it's a collection
      // bonus, not a scan.
      wonderSets = newlyCompletedSets(classesBefore, uni.research.classesDiscovered);
      for (const s of wonderSets) {
        uni.research.points += s.bonus;
        uni.research.totalEarned += s.bonus;
        recordEvent(uni, {
          type: "discovery",
          description: `Wonder set complete: ${s.label} (+${s.bonus} RP)`,
          effects: { wonderSet: s.id, researchValue: s.bonus },
        });
      }

      // Legacy echoes: each pays once, so it's marked on the universe's own
      // list (survives discovery eviction). Echoes are memories: they pay
      // research and nothing else - no matter crosses from another universe.
      for (const d of accepted.filter((a) => a.category === "echo")) {
        const echo = (uni.echoes || []).find((e) => e && e.id === d.id);
        if (!echo) continue;
        echo.foundAt = new Date();
        uni.markModified("echoes");
      }

      for (const d of accepted.filter((a) => a.rarity === "rare" || a.rarity === "exceptional" || a.rarity === "legendary")) {
        recordEvent(uni, {
          type: "discovery",
          description: d.category === "echo"
            ? `Found an echo of a past universe: ${d.name}`
            : `Cataloged ${d.name} (${d.objectClass})`,
          effects: { discoveryId: d.id, rarity: d.rarity, researchValue: d.researchValue }
        });
      }

      uni.markModified("discoveries");
      uni.markModified("research");
      uni.lastModified = new Date();
      await uni.save();

      console.log(`🔭 ${accepted.length} discoveries (+${earned} RP) in ${uni.name}`);
    }

    const newAchievements = accepted.length > 0 ? await awardAchievements(User, req.user.id, uni) : [];

    return res.json({
      ok: true,
      accepted: accepted.map((d) => d.id),
      duplicates,
      rejected,
      research: uni.research,
      newAchievements,
      daily,
      wonderSets,
      // Echo finds change these two; send them back so the client is exact.
      echoes: uni.echoes,
      materials: uni.materials
    });
  } catch (err) {
    console.error("Discoveries error:", err);
    return res.status(500).json({ ok: false, error: "Failed to record discoveries" });
  }
});

// Claim a live cosmic event reward (supernova capture / comet sample /
// derelict salvage). Rate-limited per event kind server-side - see
// utils/eventRewards.js for why this is cooldown-trust rather than proof.
router.post("/:id/event-reward", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe already ended" });
    }

    const result = claimEventReward(uni, req.body.kind);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.reason, cooldown: !!result.cooldown });
    }

    recordEvent(uni, {
      type: "cosmic_event",
      description: result.title,
      effects: { kind: req.body.kind, reward: result.reward }
    });

    uni.markModified("research");
    uni.markModified("eventRewards");
    uni.markModified("significantEvents");
    uni.lastModified = new Date();
    await uni.save();

    return res.json({ ok: true, reward: result.reward, title: result.title, universe: uni });
  } catch (err) {
    console.error("Event reward error:", err);
    return res.status(500).json({ ok: false, error: "Claim failed" });
  }
});

// The Life Comet: the player threw a life-bearing comet at a world, and the
// client is asking whether life takes hold there. utils/seedLife.js holds the
// rules (id shapes under this seed, cap, cooldown, one seeding per world).
router.post("/:id/seed-life", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe already ended" });
    }

    const result = seedLife(uni, req.body);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.reason, code: result.code, cooldown: !!result.cooldown });
    }

    ["civilizations", "metrics", "eventRewards", "currentState", "milestones", "significantEvents"]
      .forEach((path) => uni.markModified(path));
    uni.lastModified = new Date();
    await uni.save();

    return res.json({ ok: true, civId: result.civ.id, people: result.people, universe: uni });
  } catch (err) {
    console.error("Seed life error:", err);
    return res.status(500).json({ ok: false, error: "Seeding failed" });
  }
});

// Claim a completed mission. Completion is validated server-side against
// live universe state; the reward flows through the research economy and a
// replacement objective is issued automatically.
router.post("/:id/claim-mission", async (req, res) => {
  try {
    const { missionId } = req.body;
    if (!missionId) {
      return res.status(400).json({ ok: false, error: "missionId required" });
    }

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Cannot claim missions in an ended universe" });
    }

    const result = claimMission(uni, missionId);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.reason });
    }

    recordEvent(uni, {
      type: "mission",
      description: `Objective complete: ${result.mission.title} (+${result.reward} RP)`,
      effects: { missionId, templateId: result.mission.templateId, reward: result.reward }
    });

    uni.markModified("missions");
    uni.markModified("research");
    uni.markModified("significantEvents");
    uni.lastModified = new Date();
    await uni.save();

    console.log(`🎯 Mission claimed in ${uni.name}: ${result.mission.title} (+${result.reward} RP)`);

    const newAchievements = await awardAchievements(User, req.user.id, uni);

    return res.json({ ok: true, reward: result.reward, title: result.mission.title, newAchievements, universe: uni });
  } catch (err) {
    console.error("Claim mission error:", err);
    return res.status(500).json({ ok: false, error: "Claim failed" });
  }
});

// First Contact: interact with a civilization (observe / uplift / pacify).
// All effects, costs, and the uplift backfire roll are server-side
// (utils/contactSystem.js) - the client only names the civ and the action.
router.post("/:id/contact-civilization", async (req, res) => {
  try {
    const { civId, action } = req.body;
    if (!civId || !action) {
      return res.status(400).json({ ok: false, error: "civId and action required" });
    }

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Cannot contact civilizations in an ended universe" });
    }

    const result = applyContact(uni, civId, action);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.reason });
    }

    recordEvent(uni, {
      type: "contact",
      description: result.message,
      effects: { civId, action, outcome: result.outcome, cost: result.cost ?? 0, reward: result.reward ?? 0 }
    });

    uni.markModified("civilizations");
    uni.markModified("research");
    uni.markModified("significantEvents");
    uni.markModified("activeWars"); // arm mutates scores; broker removes entries
    uni.markModified("metrics");    // broker increments warsBrokered
    uni.lastModified = new Date();
    await uni.save();

    console.log(`🛸 Contact [${action}/${result.outcome}] with ${civDesignation(civId)} in ${uni.name}`);

    const newAchievements = await awardAchievements(User, req.user.id, uni);

    return res.json({
      ok: true,
      outcome: result.outcome,
      message: result.message,
      cost: result.cost ?? 0,
      reward: result.reward ?? 0,
      newAchievements,
      universe: uni
    });
  } catch (err) {
    console.error("Contact error:", err);
    return res.status(500).json({ ok: false, error: "Contact failed" });
  }
});

// Answer a civilization's petition (utils/petitionSystem.js). Body:
// { civId, petitionId, optionId }. Server validates the petition is still the
// live one and applies the chosen outcome.
router.post("/:id/respond-petition", async (req, res) => {
  try {
    const { civId, petitionId, optionId } = req.body;
    if (!civId || !petitionId || !optionId) {
      return res.status(400).json({ ok: false, error: "civId, petitionId and optionId required" });
    }

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;
    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Cannot respond in an ended universe" });
    }

    const result = respondToPetition(uni, civId, petitionId, optionId);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.reason });
    }

    recordEvent(uni, {
      type: "contact",
      description: result.message,
      effects: { civId, petition: result.kind, optionId }
    });

    uni.markModified("civilizations");
    uni.markModified("research");
    uni.markModified("significantEvents");
    uni.markModified("activeWars"); // arm/broker options mutate wars
    uni.markModified("metrics");
    uni.lastModified = new Date();
    await uni.save();

    console.log(`📜 Petition [${result.kind}/${optionId}] answered for ${civDesignation(civId)} in ${uni.name}`);

    const newAchievements = await awardAchievements(User, req.user.id, uni);
    return res.json({ ok: true, kind: result.kind, optionId, message: result.message, newAchievements, universe: uni });
  } catch (err) {
    console.error("Petition response error:", err);
    return res.status(500).json({ ok: false, error: "Petition response failed" });
  }
});

// Purchase a ship upgrade with research points. Costs and level caps live in
// utils/upgradeCatalog.js (server-authoritative); the client only names the
// track it wants.
router.post("/:id/upgrade", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Cannot outfit a ship in an ended universe" });
    }

    const check = validatePurchase(uni, req.body.track);
    if (!check.ok) {
      return res.status(400).json({ ok: false, error: check.reason });
    }

    uni.research.points -= check.cost;
    // RP paid for the design; matter builds the thing (utils/recipes.js).
    // Mk 1 requires none, so early game spends exactly what it always did.
    uni.materials = spend(uni.materials, check.requirement);
    uni.upgrades[req.body.track] = check.nextLevel;

    recordEvent(uni, {
      type: "upgrade",
      description: `Installed ${check.label} Mk ${check.nextLevel}`,
      effects: {
        track: req.body.track, level: check.nextLevel,
        cost: check.cost, materials: check.requirement || null,
      }
    });

    uni.markModified("upgrades");
    uni.markModified("research");
    uni.markModified("materials");
    uni.lastModified = new Date();
    await uni.save();

    console.log(`🔧 ${check.label} Mk ${check.nextLevel} installed (-${check.cost} RP) in ${uni.name}`);

    const newAchievements = await awardAchievements(User, req.user.id, uni);

    return res.json({
      ok: true,
      upgrades: uni.upgrades,
      research: uni.research,
      materials: uni.materials,
      newAchievements
    });
  } catch (err) {
    console.error("Upgrade error:", err);
    return res.status(500).json({ ok: false, error: "Failed to purchase upgrade" });
  }
});

// Commit to (or clear) a doctrine - the build-identity layer. Respec-friendly:
// switching is free, because the identity lives in the tradeoff you're playing
// with, not in punishing lock-in. Server-authoritative so its reward effects
// (containment) can't be spoofed.
router.post("/:id/doctrine", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;
    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Cannot re-doctrine a ship in an ended universe" });
    }

    let { doctrine } = req.body;
    if (doctrine === "none") doctrine = null;
    if (!isValidDoctrine(doctrine)) {
      return res.status(400).json({ ok: false, error: "Unknown doctrine" });
    }

    uni.doctrine = doctrine;
    recordEvent(uni, {
      type: "upgrade",
      description: doctrine ? `Adopted the ${doctrine} doctrine` : "Reverted to a stock configuration",
      effects: { doctrine },
    });
    uni.lastModified = new Date();
    await uni.save();

    return res.json({ ok: true, doctrine: uni.doctrine });
  } catch (err) {
    console.error("Doctrine error:", err);
    return res.status(500).json({ ok: false, error: "Failed to set doctrine" });
  }
});

// Report destroyed civilization vessels. The client renders the dogfight; the
// server owns every lasting consequence (regard, militarization, war score).
// Kill counts are clamped and the war is verified server-side, so a tampered
// client can shift a war by at most one clamped strike per request.
router.post("/:id/war-strike", async (req, res) => {
  try {
    const { civId, kills, defendingCivId } = req.body;
    if (!civId) return res.status(400).json({ ok: false, error: "civId required" });

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe has ended" });
    }

    const result = applyWarStrike(uni, civId, kills, { defendingCivId });
    if (!result.ok) return res.status(400).json({ ok: false, error: result.reason });

    recordEvent(uni, {
      type: result.brokeSiege ? "war" : "civilization",
      description: result.message,
      effects: result.effects,
    });

    uni.markModified("civilizations");
    uni.markModified("activeWars");
    uni.lastModified = new Date();
    await uni.save();

    return res.json({
      ok: true,
      message: result.message,
      brokeSiege: result.brokeSiege,
      universe: uni,
    });
  } catch (err) {
    console.error("War strike error:", err);
    return res.status(500).json({ ok: false, error: "Failed to record strike" });
  }
});

/**
 * A siege the player failed to break: bombers reached a world and completed
 * `runs` bombardment runs against it. The client batches these; the server
 * decides what they cost, up to and including the end of a species.
 */
router.post("/:id/bombard", async (req, res) => {
  try {
    const { civId, runs, attackerCivId } = req.body;
    if (!civId || !attackerCivId) {
      return res.status(400).json({ ok: false, error: "civId and attackerCivId required" });
    }

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe has ended" });
    }

    const result = applyBombardment(uni, civId, runs, { attackerCivId });
    if (!result.ok) return res.status(400).json({ ok: false, error: result.reason });

    recordEvent(uni, {
      type: result.extinct ? "extinction" : "war",
      description: result.message,
      effects: result.effects,
    });

    uni.markModified("civilizations");
    uni.markModified("activeWars");
    uni.markModified("currentState");
    uni.lastModified = new Date();
    await uni.save();

    return res.json({
      ok: true,
      message: result.message,
      extinct: result.extinct,
      universe: uni,
    });
  } catch (err) {
    console.error("Bombardment error:", err);
    return res.status(500).json({ ok: false, error: "Failed to record bombardment" });
  }
});

/**
 * Harvest matter from a cosmic source.
 *
 * The client reports WHAT it harvested from and how well it did; the server
 * decides what that yields. The era gate is enforced here rather than trusted,
 * because unlike the classify bonus this IS verifiable - the server owns
 * currentState, so it knows whether this universe has forged gold yet.
 */
router.post("/:id/harvest", async (req, res) => {
  try {
    const { source, grade } = req.body;
    if (!source) return res.status(400).json({ ok: false, error: "source required" });

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe has ended" });
    }

    const result = grantHarvest(uni, source, grade);
    if (!result.ok) {
      // An empty source is a legitimate outcome, not an error - the universe
      // simply hasn't made anything of that kind yet. 200 so the client can
      // explain it rather than treat it as a failure.
      return res.json({ ok: false, empty: !!result.empty, reason: result.reason });
    }

    uni.markModified("materials");
    uni.lastModified = new Date();
    await uni.save();

    return res.json({
      ok: true,
      id: result.id,
      amount: result.amount,
      materials: uni.materials,
    });
  } catch (err) {
    console.error("Harvest error:", err);
    return res.status(500).json({ ok: false, error: "Failed to record harvest" });
  }
});

/**
 * Place an artifact - the only thing in this game the player MAKES.
 *
 * Spends matter, puts an object in the world at a position AND a cosmic scale,
 * and copies it to the account so the work outlives the universe. The account
 * copy is deliberately non-fatal: losing it costs an echo later, losing the
 * player's matter would cost them the build.
 */
router.post("/:id/artifact", async (req, res) => {
  try {
    const { kind, x, y, scale, path, note, civId } = req.body;
    if (!kind) return res.status(400).json({ ok: false, error: "kind required" });

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Nothing can be built in an ended universe" });
    }

    const result = placeArtifact(uni, { kind, x, y, scale, path, note, civId });
    if (!result.ok) return res.status(400).json({ ok: false, error: result.reason });

    recordEvent(uni, {
      type: "artifact",
      description: `Raised a ${result.artifact.label}${result.artifact.note ? ` — "${result.artifact.note}"` : ""}`,
      effects: { kind, x: result.artifact.x, y: result.artifact.y },
    });

    uni.markModified("materials");
    uni.markModified("artifacts");
    uni.lastModified = new Date();
    await uni.save();

    try {
      const user = await User.findById(req.user.id).select("works");
      if (user) {
        const { works, added } = recordWork(user.works, result.artifact, uni);
        if (added) { user.works = works; await user.save(); }
      }
    } catch (err) {
      console.error("Work record failed (non-fatal):", err.message);
    }

    return res.json({
      ok: true,
      artifact: result.artifact,
      materials: uni.materials,
      artifacts: uni.artifacts,
    });
  } catch (err) {
    console.error("Artifact error:", err);
    return res.status(500).json({ ok: false, error: "Failed to raise artifact" });
  }
});

// Get engine stats without mutating model
router.get("/:id/stats", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res, { lean: true });
    if (!uni) return;

    const Physics = new PhysicsEngine(uni, { seed: uni.seed });
    const stats = Physics.getStatistics();
    
    return res.json({ ok: true, stats });
  } catch (err) {
    console.error("Get stats error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Get all anomalies for a universe
router.get("/:id/anomalies", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res, { lean: true, select: 'anomalies userId' });
    if (!uni) return;

    const anomalies = uni.anomalies || [];
    const active = anomalies.filter(a => !a.resolved);
    const resolved = anomalies.filter(a => a.resolved);

    return res.json({ 
      ok: true, 
      anomalies,
      active,
      resolved,
      counts: {
        total: anomalies.length,
        active: active.length,
        resolved: resolved.length
      }
    });
  } catch (err) {
    console.error("Get anomalies error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Get ML predictions
router.get("/:id/predictions", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res, { lean: true });
    if (!uni) return;

    const Predictor = new MLPredictor(uni);
    const predictions = Predictor.generatePredictions();
    
    return res.json({ ok: true, predictions });
  } catch (err) {
    console.error("Get predictions error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Get end condition status
router.get("/:id/end-conditions", async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res, { lean: true });
    if (!uni) return;

    const diffOpts = difficultyOptions(uni.difficulty || "Intermediate");
    const EndChecker = new EndConditions(uni, {
      difficultyModifier: diffOpts.difficultyModifier
    });
    
    const status = EndChecker.getEndConditionStatus();
    const warnings = EndChecker.getWarnings();
    
    return res.json({ ok: true, status, warnings });
  } catch (err) {
    console.error("Get end conditions error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Bulk cleanup resolved anomalies
router.post("/:id/cleanup-anomalies", async (req, res) => {
  try {
    const { keepRecentMinutes = 60 } = req.body;

    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const cutoffTime = Date.now() - keepRecentMinutes * 60 * 1000;
    const before = uni.anomalies.length;
    
    uni.anomalies = uni.anomalies.filter(a => 
      !a.resolved || new Date(a.resolvedAt || a.timestamp).getTime() > cutoffTime
    );
    
    const removed = before - uni.anomalies.length;
    
    if (removed > 0) {
      uni.markModified('anomalies');
      uni.lastModified = new Date();
      await uni.save();
      
      console.log(`🧹 Cleaned ${removed} old resolved anomalies from ${uni.name}`);
    }

    return res.json({ 
      ok: true, 
      removed,
      remaining: uni.anomalies.length 
    });
  } catch (err) {
    console.error("Cleanup anomalies error:", err);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// ============================================================
// DEV / TEST ENDPOINTS (admin only)
//
// Every route below runs requireAdmin, which re-checks isAdmin against the
// DB per request - the flag itself is only settable by editing the user
// document in MongoDB directly, so regular players cannot reach these even
// by calling the API by hand. All input amounts are clamped server-side.
// ============================================================

// Fast-forward the simulation by N steps regardless of wall-clock time
router.post("/:id/dev/fast-forward", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;
    if (uni.status === "ended") {
      return res.status(400).json({ ok: false, error: "Universe already ended" });
    }

    const steps = Math.max(1, Math.min(500, Math.floor(Number(req.body.steps) || 1)));
    // Snapshot the reservoir before advancing so the dev console can show the
    // exact stability trajectory a jump produced (the whole point of the tool
    // is watching drain / escalation / crisis build across a fast-forward).
    const stabilityBefore = uni.currentState.stabilityIndex;
    const result = advanceUniverse(uni, new Date(), { forceSteps: steps });
    await uni.save();

    const cs = uni.currentState;
    console.log(`🛠️ [DEV] Fast-forwarded ${uni.name} by ${result.steps} steps`);
    return res.json({
      ok: true,
      steps: result.steps,
      stability: {
        before: stabilityBefore,
        after: cs.stabilityIndex,
        ceiling: cs.stabilityCeiling,
        criticalSteps: cs.criticalSteps || 0,
        crisisWindow: difficultyStability(uni.difficulty || "Intermediate").crisisWindow,
        activeAnomalies: (uni.anomalies || []).filter((a) => !a.resolved).length,
      },
      ended: uni.status === "ended",
      endCondition: uni.endCondition || null,
      stats: result.Physics.getStatistics(),
      universe: uni,
    });
  } catch (err) {
    console.error("Dev fast-forward error:", err);
    return res.status(500).json({ ok: false, error: "Fast-forward failed" });
  }
});

// Grant research points
router.post("/:id/dev/grant-research", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const points = Math.max(1, Math.min(100000, Math.floor(Number(req.body.points) || 0)));
    if (!uni.research) uni.research = {};
    uni.research.points = (uni.research.points || 0) + points;
    uni.markModified("research");
    await uni.save();

    console.log(`🛠️ [DEV] Granted ${points} RP in ${uni.name}`);
    return res.json({ ok: true, granted: points, universe: uni });
  } catch (err) {
    console.error("Dev grant-research error:", err);
    return res.status(500).json({ ok: false, error: "Grant failed" });
  }
});

// Force-spawn anomalies near the player (no probability gates, no effects
// applied to universe state - just interactable test targets)
router.post("/:id/dev/spawn-anomalies", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const count = Math.max(1, Math.min(10, Math.floor(Number(req.body.count) || 1)));
    const AnomalyGen = new AnomalyGenerator(uni, {
      seed: `${uni.seed}:dev:${Date.now()}`,
      playerPosition: uni.lastPlayerPosition,
      anomalyIdFactory: () => `${uni._id.toString()}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
    });
    const created = AnomalyGen.forceSpawn(count);

    uni.markModified("anomalies");
    await uni.save();

    console.log(`🛠️ [DEV] Spawned ${created.length} anomalies in ${uni.name}`);
    return res.json({ ok: true, created, universe: uni });
  } catch (err) {
    console.error("Dev spawn-anomalies error:", err);
    return res.status(500).json({ ok: false, error: "Spawn failed" });
  }
});

// Force-start a war between the two most recently spawned living civs
router.post("/:id/dev/start-war", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const alive = (uni.civilizations || []).filter((c) => !c.extinct);
    if (alive.length < 2) {
      return res.status(400).json({ ok: false, error: "Need 2+ living civilizations (spawn some first)" });
    }

    const [a, b] = alive.slice(-2);
    if (!Array.isArray(uni.activeWars)) uni.activeWars = [];
    uni.activeWars.push({
      id: `war_${Date.now()}_dev`,
      a: a.id, b: b.id, scoreA: 0, scoreB: 0, startedAt: new Date()
    });
    recordEvent(uni, {
      type: "war",
      description: `War erupts between ${civDesignation(a.id)} and ${civDesignation(b.id)}. Both fleets are burning fuel toward the frontier.`,
      effects: { outcome: "outbreak", a: a.id, b: b.id }
    });

    uni.markModified("activeWars");
    uni.markModified("significantEvents");
    await uni.save();

    console.log(`🛠️ [DEV] War started in ${uni.name}`);
    return res.json({ ok: true, universe: uni });
  } catch (err) {
    console.error("Dev start-war error:", err);
    return res.status(500).json({ ok: false, error: "War failed to start (ironic)" });
  }
});

/**
 * One-click siege: two Type II powers spawned next door and immediately at
 * war, so the whole fleet-combat loop (raid waves, escorts, bombardment,
 * extinction) is one button away instead of four setup steps.
 */
router.post("/:id/dev/stage-siege", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const engine = new PhysicsEngine(uni, {
      seed: `${uni.seed}:dev:${Date.now()}`,
      playerPosition: uni.lastPlayerPosition,
      civSpawnRange: { min: 1, max: 2 }
    });
    engine._spawnCivilizations(2, (uni.currentState?.age || 0) / 1e9);

    // Only Type II+ can project force at another world, so both sides need
    // the tier (and the technology to justify it) for the siege to happen.
    const [a, b] = uni.civilizations.slice(-2);
    for (const civ of [a, b]) {
      civ.type = "Type2";
      civ.technology = Math.max(civ.technology || 0, 55);
      civ.warlikeness = 0.7;
    }
    uni.currentState.civilizationCount = (uni.currentState.civilizationCount || 0) + 2;
    uni.currentState.civilizationsCreated = (uni.currentState.civilizationsCreated || 0) + 2;

    if (!Array.isArray(uni.activeWars)) uni.activeWars = [];
    uni.activeWars.push({
      id: `war_${Date.now()}_dev`,
      a: a.id, b: b.id, scoreA: 0, scoreB: 0, startedAt: new Date()
    });
    recordEvent(uni, {
      type: "war",
      description: `War erupts between ${civDesignation(a.id)} and ${civDesignation(b.id)}. A strike force is already under way.`,
      effects: { outcome: "outbreak", a: a.id, b: b.id }
    });

    uni.markModified("civilizations");
    uni.markModified("currentState");
    uni.markModified("activeWars");
    uni.markModified("significantEvents");
    await uni.save();

    console.log(`🛠️ [DEV] Siege staged in ${uni.name}`);
    return res.json({ ok: true, universe: uni });
  } catch (err) {
    console.error("Dev stage-siege error:", err);
    return res.status(500).json({ ok: false, error: "Failed to stage siege" });
  }
});

/**
 * Re-arm the scripted first siege so it can be tested more than once: clears
 * the one-shot stamp and removes the scripted war (and the two civs it was
 * staged with), leaving a natural universe behind. The next live tick with an
 * observed civ and no Type II will stage a fresh one.
 */
router.post("/:id/dev/reset-opening-siege", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const scripted = (uni.activeWars || []).filter((w) => w.scripted);
    const stagedIds = new Set(scripted.flatMap((w) => [w.a, w.b]));

    uni.activeWars = (uni.activeWars || []).filter((w) => !w.scripted);
    uni.civilizations = (uni.civilizations || []).filter((c) => !stagedIds.has(c.id));
    uni.currentState.civilizationCount = Math.max(
      0, (uni.currentState.civilizationCount || 0) - stagedIds.size
    );
    uni.scriptedSiegeAt = null;

    uni.markModified("civilizations");
    uni.markModified("currentState");
    uni.markModified("activeWars");
    await uni.save();

    console.log(`🛠️ [DEV] Opening siege re-armed for ${uni.name}`);
    return res.json({ ok: true, removed: stagedIds.size, universe: uni });
  } catch (err) {
    console.error("Dev reset-opening-siege error:", err);
    return res.status(500).json({ ok: false, error: "Failed to reset opening siege" });
  }
});

/**
 * Jump this universe's ENRICHMENT so the material era-gates can be tested.
 *
 * metallicity and stellarGenerations climb over hundreds of simulation steps,
 * which means a fresh universe can never show you gold, uranium or a kilonova
 * - the gates in utils/materials.js are simply unreachable by playing for a
 * few minutes. This sets them directly.
 *
 * Deliberately does NOT touch age, stability or anomalies: this is a materials
 * testing tool, not a time machine, and conflating the two would make it
 * useless for isolating what it's meant to isolate.
 */
router.post("/:id/dev/set-era", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v)));
    const cs = uni.currentState;

    if (req.body.metallicity !== undefined) cs.metallicity = clamp(req.body.metallicity, 0, 1);
    if (req.body.stellarGenerations !== undefined) cs.stellarGenerations = clamp(req.body.stellarGenerations, 0, 10);
    if (req.body.blackHoleCount !== undefined) cs.blackHoleCount = Math.max(0, Number(req.body.blackHoleCount));

    uni.markModified("currentState");
    await uni.save();

    console.log(`🛠️ [DEV] Era set in ${uni.name}: Z=${cs.metallicity} gen=${cs.stellarGenerations} BH=${cs.blackHoleCount}`);
    return res.json({ ok: true, universe: uni });
  } catch (err) {
    console.error("Dev set-era error:", err);
    return res.status(500).json({ ok: false, error: "Failed to set era" });
  }
});

/** Fill the hold, so Mk 2/Mk 3 crafting can be tested without a harvest grind. */
router.post("/:id/dev/grant-materials", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const amount = Math.max(1, Math.min(999, Math.floor(Number(req.body.amount) || 20)));
    const stock = { ...(uni.materials || {}) };
    for (const id of MATERIAL_IDS) stock[id] = (Number(stock[id]) || 0) + amount;
    uni.materials = stock;

    uni.markModified("materials");
    await uni.save();

    console.log(`🛠️ [DEV] Granted ${amount} of every material in ${uni.name}`);
    return res.json({ ok: true, materials: uni.materials, universe: uni });
  } catch (err) {
    console.error("Dev grant-materials error:", err);
    return res.status(500).json({ ok: false, error: "Failed to grant materials" });
  }
});

// Force-spawn civilizations near the player
router.post("/:id/dev/spawn-civilizations", requireAdmin, async (req, res) => {
  try {
    const uni = await findOwnedUniverse(req, res);
    if (!uni) return;

    const count = Math.max(1, Math.min(10, Math.floor(Number(req.body.count) || 1)));
    const engine = new PhysicsEngine(uni, {
      seed: `${uni.seed}:dev:${Date.now()}`,
      playerPosition: uni.lastPlayerPosition,
      // Test civs land practically next door so they're findable immediately
      civSpawnRange: { min: 1, max: 2 }
    });
    // Reuses the sim's own spawner so dev civs have the exact same shape as
    // natural ones; the caller owns the counters, mirroring _manageCivilizations
    engine._spawnCivilizations(count, (uni.currentState?.age || 0) / 1e9);

    // Optional overrides so tier and attitude features are testable without
    // grinding. `civType` sets the Kardashev tier, which gates BOTH where a
    // people is met (civPlacement) and what it can field: a Type 0 has no
    // vessels at all, Type I keeps light craft, Type II+ a real fleet.
    // Technology is raised to match, so a forced tier isn't a Type III that
    // hasn't discovered fire.
    const disposition = req.body.disposition;
    const civType = req.body.civType;
    const TIER_TECH = { Type1: 25, Type2: 55, Type3: 85 };

    if (disposition || civType) {
      for (const civ of uni.civilizations.slice(-count)) {
        // Type 0 civs never fire and field no fleet, so any attitude test
        // needs at least Type I.
        const type = TIER_TECH[civType] ? civType : (disposition ? "Type1" : civ.type);
        if (TIER_TECH[type]) {
          civ.type = type;
          civ.technology = Math.max(civ.technology || 0, TIER_TECH[type]);
        }
        if (disposition === "worship") {
          civ.relationship = 0.6;
          civ.warlikeness = Math.min(civ.warlikeness ?? 0.5, 0.4);
        } else if (disposition === "hostile") {
          civ.relationship = -0.6;
          civ.warlikeness = 0.85;
        }
      }
    }
    uni.currentState.civilizationCount = (uni.currentState.civilizationCount || 0) + count;
    uni.currentState.civilizationsCreated = (uni.currentState.civilizationsCreated || 0) + count;

    uni.markModified("civilizations");
    uni.markModified("currentState");
    await uni.save();

    console.log(`🛠️ [DEV] Spawned ${count} civilizations in ${uni.name}`);
    return res.json({ ok: true, spawned: count, universe: uni });
  } catch (err) {
    console.error("Dev spawn-civilizations error:", err);
    return res.status(500).json({ ok: false, error: "Spawn failed" });
  }
});

module.exports = router;