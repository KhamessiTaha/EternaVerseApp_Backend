// utils/densityField.js
//
// MIRROR of the frontend's src/components/game/world/densityField.js: the
// cosmic-web field (void / filament / cluster) over chunk coordinates.
//
// The server needs it for exactly one thing: utils/wonders.js picks a Wonder's
// kind from the web class of the chunk it lands in, and the server regenerates
// placement to verify Wonder claims. So this must produce IDENTICAL output to
// the client - same seedrandom version (3.0.5 on both sides), same keys, same
// thresholds. tests/wonders.test.js pins golden values that catch any drift.
const seedrandom = require("seedrandom");

const WEB_CELL_CHUNKS = 4;
const VOID_MAX = 0.42;
const CLUSTER_MIN = 0.60;

const lattice = (seed, gx, gy) => seedrandom(`${seed}#web#${gx}:${gy}`)();
const smooth = (t) => t * t * (3 - 2 * t);

function getChunkWeb(seed, chunkX, chunkY) {
  const fx = chunkX / WEB_CELL_CHUNKS;
  const fy = chunkY / WEB_CELL_CHUNKS;
  const gx = Math.floor(fx);
  const gy = Math.floor(fy);
  const tx = smooth(fx - gx);
  const ty = smooth(fy - gy);

  const v00 = lattice(seed, gx, gy);
  const v10 = lattice(seed, gx + 1, gy);
  const v01 = lattice(seed, gx, gy + 1);
  const v11 = lattice(seed, gx + 1, gy + 1);

  const density = (v00 * (1 - tx) + v10 * tx) * (1 - ty)
                + (v01 * (1 - tx) + v11 * tx) * ty;

  const webClass = density < VOID_MAX ? "void" : density < CLUSTER_MIN ? "filament" : "cluster";
  return { density, webClass };
}

module.exports = { getChunkWeb, WEB_CELL_CHUNKS };
