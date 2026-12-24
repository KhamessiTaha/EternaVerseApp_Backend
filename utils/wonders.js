// utils/wonders.js
//
// Server side of THE HUNT (docs/superpowers/specs/2026-12-23-the-hunt-design.md).
//
// MIRROR of the placement half of the frontend's world/wonders.js. Wonders pay
// 100-220 RP each, far too much to take the client's word for, so - unlike the
// classify bonus, which can't be checked without rebuilding the whole world -
// a Wonder claim is VERIFIED: the server regenerates the cell from the
// universe seed and accepts only the Wonder that is really there.
//
// Placement must match the client exactly. Same seedrandom (3.0.5), same draw
// order, same kind order and habitat weights. tests/wonders.test.js pins the
// same golden table the client's wonders.test.js pins.
const seedrandom = require("seedrandom");
const { getChunkWeb } = require("./densityField");

const CHUNK_SIZE = 1000;
const WONDER_CELL_CHUNKS = 8;
const WONDER_CHANCE = 0.6;

// ORDER and habitat weights must match the client's WONDER_KINDS exactly.
// Research values are authoritative HERE; the client copy is display-only.
const WONDER_KINDS = [
  { id: "einsteinRing", label: "Einstein Ring", research: 150, habitat: { void: 0, filament: 1, cluster: 6 } },
  { id: "bulletCluster", label: "Colliding Cluster", research: 190, habitat: { void: 0, filament: 0, cluster: 5 } },
  { id: "bhBinary", label: "Black Hole Binary", research: 220, habitat: { void: 0, filament: 1, cluster: 3 } },
  { id: "blazar", label: "Blazar", research: 170, habitat: { void: 0, filament: 2, cluster: 3 } },
  { id: "frb", label: "Fast Radio Burst Source", research: 150, habitat: { void: 1, filament: 2, cluster: 2 } },
  { id: "magnetar", label: "Magnetar", research: 120, habitat: { void: 0, filament: 4, cluster: 1 } },
  { id: "pulsar", label: "Millisecond Pulsar", research: 110, habitat: { void: 1, filament: 4, cluster: 2 } },
  { id: "stellarStream", label: "Stellar Stream", research: 120, habitat: { void: 0, filament: 4, cluster: 2 } },
  { id: "lymanBlob", label: "Lyman-α Blob", research: 130, habitat: { void: 0, filament: 4, cluster: 1 } },
  { id: "voidGalaxy", label: "Void Galaxy", research: 100, habitat: { void: 6, filament: 0, cluster: 0 } },
  { id: "ringGalaxy", label: "Ring Galaxy", research: 130, habitat: { void: 4, filament: 2, cluster: 0 } },
  { id: "greenPea", label: "Green Pea Galaxy", research: 130, habitat: { void: 4, filament: 2, cluster: 0 } },
];

const BY_ID = Object.fromEntries(WONDER_KINDS.map((k) => [k.id, k]));
const WONDER_IDS = WONDER_KINDS.map((k) => k.id);
const WONDER_ID_RE = /^won:(-?\d+):(-?\d+)$/;

const pickHabitat = (rng, webClass) => {
  const total = WONDER_KINDS.reduce((s, k) => s + (k.habitat[webClass] || 0), 0);
  let roll = rng() * total;
  for (const k of WONDER_KINDS) {
    roll -= k.habitat[webClass] || 0;
    if (roll < 0) return k.id;
  }
  return [...WONDER_KINDS].reverse().find((k) => (k.habitat[webClass] || 0) > 0).id;
};

/** The Wonder in a cell, or null. Draw-for-draw identical to the client. */
function wonderForCell(seed, cellX, cellY) {
  const rng = seedrandom(`${seed}#wonder#${cellX}:${cellY}`);
  const isOrigin = cellX === 0 && cellY === 0;
  const present = rng() < WONDER_CHANCE;
  if (!isOrigin && !present) return null;

  const [lo, hi] = isOrigin ? [3, 5] : [1, 6];
  const span = hi - lo + 1;
  const chunkX = cellX * WONDER_CELL_CHUNKS + lo + Math.floor(rng() * span);
  const chunkY = cellY * WONDER_CELL_CHUNKS + lo + Math.floor(rng() * span);
  const x = chunkX * CHUNK_SIZE + 150 + rng() * 700;
  const y = chunkY * CHUNK_SIZE + 150 + rng() * 700;
  const { webClass } = getChunkWeb(seed, chunkX, chunkY);
  const kind = pickHabitat(rng, webClass);
  const rotation = rng() * Math.PI * 2;
  const designation = 1000 + Math.floor(rng() * 9000);

  return {
    id: `won:${cellX}:${cellY}`,
    cellX, cellY, chunkX, chunkY, x, y, kind, webClass, rotation, designation,
  };
}

// How far a claimed location may sit from the real one. The client reports the
// descriptor's own coordinates, so this only absorbs float/serialisation slop;
// anything further is a claim about a Wonder that isn't where it says.
const LOCATION_TOLERANCE = 5;

/**
 * Verify a Wonder claim against the universe's real sky.
 * Returns the authoritative Wonder, or null if the claim is false.
 */
function verifyWonderClaim(seed, raw) {
  if (typeof seed !== "string" || !raw || typeof raw.id !== "string") return null;
  const m = WONDER_ID_RE.exec(raw.id);
  if (!m) return null;
  const w = wonderForCell(seed, Number(m[1]), Number(m[2]));
  if (!w || w.kind !== raw.objectClass) return null;
  const loc = raw.location;
  if (!loc || Math.hypot(loc.x - w.x, loc.y - w.y) > LOCATION_TOLERANCE) return null;
  return w;
}

const isWonderClass = (objectClass) => !!BY_ID[objectClass];
const wonderKind = (id) => BY_ID[id] ?? null;

module.exports = {
  WONDER_KINDS, WONDER_IDS, WONDER_CELL_CHUNKS, WONDER_CHANCE,
  wonderForCell, verifyWonderClaim, isWonderClass, wonderKind,
};
