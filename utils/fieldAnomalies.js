// utils/fieldAnomalies.js
//
// Field anomalies: the dormant ones scattered through every world. They are
// DERIVED from the universe seed, never stored. MIRROR of the client's
// src/components/game/world/fieldAnomalies.js - same seedrandom (3.0.5), same
// stream key, same draw order. tests/fieldAnomalies.test.js pins the golden
// table the client pins.
//
// Presence is the caller's call: the client shows a chunk's anomalies when
// presence < min(0.95, 0.3 x turbulence); the server, which doesn't rebuild the
// density field, accepts any with presence < FIELD_PRESENCE_CAP.
const seedrandom = require("seedrandom");
const { KIND_IDS, KIND_BY_ID } = require("./anomalyCatalog");

const CHUNK_SIZE = 1000;
const FIELD_PRESENCE_CAP = 0.95;
const FIELD_ID_RE = /^f:(-?\d+):(-?\d+):(\d+)$/;

function fieldChunk(seed, cx, cy) {
  const rng = seedrandom(`${seed}#anomaly#${cx}:${cy}`);
  const presence = rng();
  const count = Math.floor(rng() * 2) + 1;
  const anomalies = [];
  for (let i = 0; i < count; i++) {
    const type = KIND_IDS[Math.floor(rng() * KIND_IDS.length)];
    const severity = Math.floor(rng() * 3) + 1;
    const x = cx * CHUNK_SIZE + rng() * CHUNK_SIZE;
    const y = cy * CHUNK_SIZE + rng() * CHUNK_SIZE;
    anomalies.push({ id: `f:${cx}:${cy}:${i}`, type, severity, x, y });
  }
  return { presence, anomalies };
}

function fieldAnomalyById(seed, id) {
  const m = FIELD_ID_RE.exec(String(id ?? ""));
  if (!m) return null;
  const cx = Number(m[1]);
  const cy = Number(m[2]);
  const i = Number(m[3]);
  const { presence, anomalies } = fieldChunk(seed, cx, cy);
  const a = anomalies[i];
  if (!a) return null;
  return { ...a, category: KIND_BY_ID[a.type].category, presence };
}

module.exports = { fieldChunk, fieldAnomalyById, FIELD_ID_RE, FIELD_PRESENCE_CAP };
