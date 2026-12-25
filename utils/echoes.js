// utils/echoes.js
//
// LEGACY ECHOES: what your past universes leave in your next one.
//
// Three things already outlive a universe on the account - the pantheon (who
// you raised to the stars), works (what you built) and, new here, the fallen
// (universes that ended). Until now they only reached a new universe as one
// line from the Curator. An echo makes each one a PLACE: a site out in the
// new cosmos that you can hunt down, scan, and be paid for.
//
//   ascendant - a species from your pantheon, still signalling
//   remnant   - something you built, or what reached here of it; returns half
//               the materials it cost, so building here seeds your next run
//   elegy     - the last light of a universe that ended
//
// SNAPSHOTTED, not derived: a universe's echoes are fixed when it is created
// (or, for universes older than this feature, the first time it loads). They
// depend on the account at that moment, which the client can't be trusted to
// report, so the server stores them and verifies claims against the stored
// list - the same model as backend anomalies, not the seed-regenerated one
// Wonders use.
//
// Pure: routes own the documents, this owns the rules.
const crypto = require("crypto");
const seedrandom = require("seedrandom");
const { ARTIFACTS } = require("./artifacts");

const ECHO_KINDS = {
  ascendant: { research: 180 },
  elegy: { research: 150 },
  remnant: { research: 100 },
};
const ECHO_KIND_IDS = Object.keys(ECHO_KINDS);

// Six is enough to make a universe feel haunted and few enough that each one
// is an event. Two per kind first, so one prolific habit (forty beacons) can't
// crowd out the species you raised or the universe you lost.
const MAX_ECHOES = 6;
const PER_KIND_FIRST = 2;

// Where they sit: past the opening Wonder's neighbourhood, inside a long
// evening's flight. World units (a sector is 1000).
const MIN_DIST = 5000;
const MAX_DIST = 18000;

// The lead circle the player is shown. The echo lies in its inner part, so a
// Deep Sweep from the edge can always hear it.
const LEAD_RADIUS = 3000;
const LEAD_FUZZ = 0.6;

// The account keeps this many fallen universes - newest first wins.
const MAX_FALLEN = 20;

// A claim must name the echo's own coordinates (the client renders the stored
// position); this only absorbs float/serialisation slop.
const LOCATION_TOLERANCE = 5;

const idOf = (v) => (v == null ? "" : String(v?._id ?? v));
const time = (d) => {
  const t = new Date(d ?? 0).getTime();
  return Number.isFinite(t) ? t : 0;
};
const str = (v, max = 80) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** Half of what an artifact cost, rounded up - what a remnant gives back. */
function remnantMaterials(artifactKind) {
  const cost = ARTIFACTS[artifactKind]?.cost;
  if (!cost) return null;
  return Object.fromEntries(Object.entries(cost).map(([m, n]) => [m, Math.ceil(n / 2)]));
}

/**
 * Every possible echo for a universe, from the account's records, excluding
 * anything that came from this universe itself (that isn't an echo, it's
 * just here). Unsorted.
 */
function echoCandidates({ pantheon = [], works = [], fallen = [] } = {}, universeId) {
  const self = idOf(universeId);
  const out = [];

  for (const p of pantheon || []) {
    if (!p?.civId || idOf(p.universeId) === self) continue;
    out.push({
      kind: "ascendant",
      key: `asc:${idOf(p.universeId)}:${p.civId}`,
      at: time(p.ascendedAt),
      source: {
        universeId: idOf(p.universeId) || null,
        universeName: str(p.universeName),
        designation: str(p.designation) || p.civId,
        ageGyr: str(String(p.ageGyr ?? ""), 12),
        rescues: Number(p.rescues) || 0,
        uplifts: Number(p.uplifts) || 0,
      },
    });
  }

  for (const w of works || []) {
    if (!w?.id || !ARTIFACTS[w.kind] || idOf(w.universeId) === self) continue;
    out.push({
      kind: "remnant",
      key: `rem:${w.id}`,
      at: time(w.placedAt),
      source: {
        universeId: idOf(w.universeId) || null,
        universeName: str(w.universeName),
        artifact: w.kind,
        label: str(w.label) || ARTIFACTS[w.kind].label,
        // The player's own words, carried across. The most personal thing an
        // echo can hold.
        note: str(w.note, 120),
      },
      materials: remnantMaterials(w.kind),
    });
  }

  for (const f of fallen || []) {
    if (!f?.universeId || idOf(f.universeId) === self) continue;
    out.push({
      kind: "elegy",
      key: `ele:${idOf(f.universeId)}`,
      at: time(f.endedAt),
      source: {
        universeId: idOf(f.universeId),
        universeName: str(f.name),
        endCondition: str(f.endCondition, 40),
        finalAgeGyr: Number(f.finalAgeGyr) || 0,
        civilizationsMet: Number(f.civilizationsMet) || 0,
        civilizationsLost: Number(f.civilizationsLost) || 0,
        ascended: Number(f.ascended) || 0,
      },
    });
  }

  return out;
}

/** Which candidates become echoes: newest first, two per kind, then the rest. */
function selectEchoes(candidates, max = MAX_ECHOES) {
  const newest = [...candidates].sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1));
  const picked = [];
  const taken = new Set();
  for (const kind of ECHO_KIND_IDS) {
    for (const c of newest.filter((x) => x.kind === kind).slice(0, PER_KIND_FIRST)) {
      if (picked.length >= max) break;
      picked.push(c);
      taken.add(c.key);
    }
  }
  for (const c of newest) {
    if (picked.length >= max) break;
    if (!taken.has(c.key)) { picked.push(c); taken.add(c.key); }
  }
  return picked;
}

const echoId = (key) => `echo:${crypto.createHash("sha1").update(key).digest("hex").slice(0, 12)}`;

/** Where an echo sits in a given universe, and the circle the player is shown. */
function placeEcho(seed, key) {
  const rng = seedrandom(`${seed}#echo#${key}`);
  const angle = rng() * Math.PI * 2;
  const dist = MIN_DIST + rng() * (MAX_DIST - MIN_DIST);
  const x = Math.cos(angle) * dist;
  const y = Math.sin(angle) * dist;
  const la = rng() * Math.PI * 2;
  const ld = Math.sqrt(rng()) * LEAD_FUZZ * LEAD_RADIUS;
  return {
    x, y,
    lead: { x: x + Math.cos(la) * ld, y: y + Math.sin(la) * ld, r: LEAD_RADIUS },
    rotation: rng() * Math.PI * 2,
  };
}

/** The echoes a universe gets, given the account's records at this moment. */
function buildEchoes(seed, account, universeId) {
  return selectEchoes(echoCandidates(account, universeId)).map((c) => ({
    id: echoId(c.key),
    kind: c.kind,
    key: c.key,
    ...placeEcho(String(seed ?? ""), c.key),
    research: ECHO_KINDS[c.kind].research,
    materials: c.materials ?? null,
    source: c.source,
    foundAt: null,
  }));
}

/**
 * Verify an echo claim against the universe's stored echoes.
 * Returns { echo } for a good claim, { duplicate: true } for one already
 * found, or null for a false one.
 */
function verifyEchoClaim(universe, raw) {
  if (!raw || typeof raw.id !== "string") return null;
  const echo = (universe?.echoes || []).find((e) => e && e.id === raw.id);
  if (!echo) return null;
  if (echo.foundAt) return { duplicate: true };
  if (raw.objectClass !== echo.kind) return null;
  const loc = raw.location;
  if (!loc || Math.hypot(loc.x - echo.x, loc.y - echo.y) > LOCATION_TOLERANCE) return null;
  return { echo };
}

/** A short, human name for an echo, for the discovery record. */
function echoName(echo) {
  const s = echo?.source || {};
  if (echo?.kind === "ascendant") return `Signal of ${s.designation || "an ascended people"}`.slice(0, 32);
  if (echo?.kind === "remnant") return `Remnant ${s.label || "work"}`.slice(0, 32);
  return `Last light of ${s.universeName || "a universe"}`.slice(0, 32);
}

// ---------------------------------------------------------------- the fallen

/** What the account remembers about a universe that just ended. */
function fallenEntry(universe, endedAt = new Date()) {
  const c = universe?.chronicle || {};
  return {
    universeId: idOf(universe?._id),
    name: universe?.name || c.name || null,
    endCondition: universe?.endCondition || c.endCondition || null,
    finalAgeGyr: Number(c.finalAgeGyr) || Math.round(((universe?.currentState?.age || 0) / 1e9) * 100) / 100,
    civilizationsMet: Number(c.civilizationsMet) || 0,
    civilizationsLost: Number(c.civilizationsLost) || 0,
    ascended: Array.isArray(c.ascended) ? c.ascended.length : (universe?.legacies || []).length,
    endedAt: c.endedAt || endedAt,
  };
}

/**
 * Add a fallen universe to the account's list. Returns { fallen, added } - a
 * NEW array only when something changed, so the caller can skip the write.
 * A universe ends once; recording it twice is a no-op.
 */
function recordFallen(fallen, universe, endedAt = new Date()) {
  const list = Array.isArray(fallen) ? fallen : [];
  const entry = fallenEntry(universe, endedAt);
  if (!entry.universeId || list.some((f) => idOf(f.universeId) === entry.universeId)) {
    return { fallen: list, added: null };
  }
  const next = [...list, entry].sort((a, b) => time(b.endedAt) - time(a.endedAt)).slice(0, MAX_FALLEN);
  return { fallen: next, added: entry };
}

module.exports = {
  ECHO_KINDS, ECHO_KIND_IDS, MAX_ECHOES, MAX_FALLEN, LEAD_RADIUS, MIN_DIST, MAX_DIST,
  remnantMaterials, echoCandidates, selectEchoes, placeEcho, buildEchoes,
  verifyEchoClaim, echoName, fallenEntry, recordFallen, echoId,
};
