// utils/seedLife.js
//
// The Life Comet: the player catches a life-bearing comet, carries it down into
// a star system and throws it at a world. The comet, the throw and the birth
// time-lapse are client spectacle; this is where the server decides whether
// life actually takes hold. Same trust model as utils/eventRewards.js - the
// server can't regenerate a star system, so it checks what it CAN check (the
// planet id belongs to the named star under this universe's seed), and
// rate-limits the rest: a hard cap, a cooldown, never the same world twice.
//
// Seeded peoples skip four billion years of waiting, so they are rare by
// construction - see docs/superpowers/specs/2026-12-30-life-comet-design.md.
const { recordEvent } = require("./eventLog");

const LIFE_CLASSES = ["terran", "ocean", "desert", "rocky", "ice"];
const SEED_CAP = 3;
const SEED_COOLDOWN_MS = 15 * 60 * 1000;

// Temperament by world. Bands are [min, max].
const TEMPERAMENT = {
  ocean: { people: "sea-born", warlikeness: [0.05, 0.2], developmentLevel: [0.4, 0.6], stability: [0.78, 0.82] },
  terran: { people: "garden-world", warlikeness: [0.2, 0.4], developmentLevel: [0.5, 0.7], stability: [0.72, 0.77] },
  desert: { people: "desert-hardened", warlikeness: [0.25, 0.45], developmentLevel: [0.4, 0.6], stability: [0.78, 0.82] },
  rocky: { people: "stone-world", warlikeness: [0.2, 0.4], developmentLevel: [0.6, 0.8], stability: [0.72, 0.77] },
  ice: { people: "ice-world", warlikeness: [0.1, 0.25], developmentLevel: [0.3, 0.45], stability: [0.82, 0.85] },
};

const GALAXY_ID = /^obj:-?\d+:-?\d+:\d+$/;
const STAR_ID = /^s:-?\d+:-?\d+:\d+$/;

const refuse = (code, reason, extra = {}) => ({ ok: false, code, reason, ...extra });

// Planet ids are `p:${worldSeed}:${i}` with the planetary worldSeed
// `${universeSeed}#sys#${starId}` (client world/worldScales.js), and a system
// holds at most 6 planets - one digit is plenty.
function isPlanetOfStar(universeSeed, starId, planetId) {
  if (typeof planetId !== "string") return false;
  const prefix = `p:${universeSeed}#sys#${starId}:`;
  return planetId.startsWith(prefix) && /^\d$/.test(planetId.slice(prefix.length));
}

function validShape(universe, b) {
  if (!b || typeof b !== "object") return false;
  if (typeof b.galaxyId !== "string" || !GALAXY_ID.test(b.galaxyId)) return false;
  if (typeof b.starId !== "string" || !STAR_ID.test(b.starId)) return false;
  if (!isPlanetOfStar(String(universe.seed), b.starId, b.planetId)) return false;
  if (typeof b.planetName !== "string") return false;
  const name = b.planetName.trim();
  if (!name || name.length > 60) return false;
  return Number.isFinite(b.galaxyX) && Number.isFinite(b.galaxyY);
}

const band = ([min, max], rand) => min + rand() * (max - min);

/**
 * Seed life on a world. Mutates `universe` only on success.
 * @returns {{ok: true, civ: object, people: string} | {ok: false, code: string, reason: string, cooldown?: boolean}}
 */
function seedLife(universe, body, { now = Date.now(), rand = Math.random } = {}) {
  if (!validShape(universe, body)) return refuse("shape", "That world can't be found");
  if (!LIFE_CLASSES.includes(body.planetClass)) return refuse("class", "Nothing can take hold on that world");
  if ((universe.metrics?.worldsSeeded ?? 0) >= SEED_CAP) {
    return refuse("cap", "This universe can hold no more of your seeds");
  }
  const last = universe.eventRewards?.seedLife;
  if (last !== undefined && last !== null && now - last < SEED_COOLDOWN_MS) {
    return refuse("cooldown", "The last seeding is still settling - try again later", { cooldown: true });
  }
  if ((universe.civilizations || []).some((c) => c?.home?.planetId === body.planetId)) {
    return refuse("seeded", "Life already took hold there");
  }

  const t = TEMPERAMENT[body.planetClass];
  const planetName = body.planetName.trim();
  const civ = {
    id: `civ_seed_${now}_${rand().toString(36).slice(2, 9)}`,
    type: "Type0",
    createdAt: new Date(now),
    age: 0,
    developmentLevel: band(t.developmentLevel, rand),
    technology: rand() * 3,
    stability: band(t.stability, rand),
    population: Math.floor(1e5 + rand() * 9e5),
    resourceDepletion: 0,
    warlikeness: band(t.warlikeness, rand),
    extinct: false,
    location: { x: body.galaxyX, y: body.galaxyY },
    observed: false,
    uplifts: 0,
    pacifies: 0,
    // Type 0 and >= 0.45 -> civAttitude "worship": they watched the sky
    // throw them into being.
    relationship: 0.6,
    home: { path: [body.galaxyId, body.starId], planetId: body.planetId, planetName },
    seeded: { at: new Date(now), planetClass: body.planetClass, people: t.people },
  };

  if (!Array.isArray(universe.civilizations)) universe.civilizations = [];
  universe.civilizations.push(civ);

  if (!universe.metrics) universe.metrics = {};
  universe.metrics.worldsSeeded = (universe.metrics.worldsSeeded ?? 0) + 1;
  if (!universe.eventRewards) universe.eventRewards = {};
  universe.eventRewards.seedLife = now;
  if (!universe.currentState) universe.currentState = {};
  const cs = universe.currentState;
  cs.civilizationCount = (cs.civilizationCount ?? 0) + 1;
  cs.civilizationsCreated = (cs.civilizationsCreated ?? 0) + 1;
  if (!universe.milestones) universe.milestones = {};
  if (!universe.milestones.firstCivilization) universe.milestones.firstCivilization = true;

  recordEvent(universe, {
    type: "life_seeded",
    description: `The warden seeded life on ${planetName} - a ${t.people} people.`,
    effects: { civId: civ.id, planetId: body.planetId, planetClass: body.planetClass },
  });

  return { ok: true, civ, people: t.people };
}

module.exports = { seedLife, isPlanetOfStar, LIFE_CLASSES, TEMPERAMENT, SEED_CAP, SEED_COOLDOWN_MS };
