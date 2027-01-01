// utils/surges.js
//
// Surges: a ring of awake tears opening around the player at once. They used
// to be invented by the client; now the server issues them, so every tear is a
// real stored anomaly and a seal can be checked like any other.
// Spec: docs/superpowers/specs/2027-01-01-anomalies-design.md
//
// A surge stores its live tears plus RESERVE hidden ones. The hidden tears stay
// out of sight and don't drain until REVEAL_MS; then settleSurges either shows
// them (the surge is still open, so it escalates) or removes them (the player
// had already sealed every live tear). Every tear expires LIFETIME_MS after the
// surge opened; an expired tear can't be sealed and is dropped.
const { KIND_IDS, KIND_BY_ID } = require("./anomalyCatalog");

const SURGE = {
  RESERVE: 2,
  LIFETIME_MS: 110000,
  REVEAL_MS: 34000,
  MIN_GAP_MS: 60000,
  RING_MIN: 420,
  RING_MAX: 860,
  COUNT_MIN: 3,
  COUNT_MAX: 8,
};

const ms = (d) => (d == null ? NaN : new Date(d).getTime());
const stabilityOf = (universe) => {
  const s = universe.currentState?.stabilityIndex;
  return typeof s === "number" && Number.isFinite(s) ? Math.max(0, Math.min(1, s)) : 0.5;
};

function surgeOpen(universe, now) {
  return (universe.anomalies || []).some(
    (a) => a.surgeId && !a.resolved && !a.reserve && !(ms(a.expiresAt) <= now)
  );
}

function rollSeverity(rand, stability) {
  const roll = rand() + (1 - stability) * 0.6;
  if (roll > 1.1) return 3;
  if (roll > 0.65) return 2;
  return 1;
}

function createSurge(universe, { x, y, count, now, rand = Math.random, idFactory, bypassGap = false }) {
  if (surgeOpen(universe, now)) return { ok: false, status: 409, reason: "surge open" };
  const last = ms(universe.lastSurgeAt);
  if (!bypassGap && Number.isFinite(last) && now - last < SURGE.MIN_GAP_MS) {
    return { ok: false, status: 409, reason: "too soon" };
  }

  const stability = stabilityOf(universe);
  const live = Number.isFinite(count)
    ? Math.max(SURGE.COUNT_MIN, Math.min(SURGE.COUNT_MAX, Math.floor(count)))
    : SURGE.COUNT_MIN + Math.floor((1 - stability) * 3);

  const surgeId = `surge_${now}_${Math.floor(rand() * 1e6)}`;
  const expiresAt = new Date(now + SURGE.LIFETIME_MS);
  const revealAt = new Date(now + SURGE.REVEAL_MS);
  const tears = [];
  for (let i = 0; i < live + SURGE.RESERVE; i++) {
    const type = KIND_IDS[Math.floor(rand() * KIND_IDS.length)];
    const severity = rollSeverity(rand, stability);
    const angle = rand() * Math.PI * 2;
    const dist = SURGE.RING_MIN + rand() * (SURGE.RING_MAX - SURGE.RING_MIN);
    tears.push({
      id: idFactory(),
      type,
      category: KIND_BY_ID[type].category,
      severity,
      timestamp: new Date(now),
      resolved: false,
      resolvedAt: null,
      effectsRaw: {},
      location: { x: x + Math.cos(angle) * dist, y: y + Math.sin(angle) * dist, z: 0 },
      radius: 1000 * severity,
      description: `Surge tear: ${KIND_BY_ID[type].label.toLowerCase()}`,
      decayRate: 0,
      stepsUnresolved: 0,
      origin: "surge",
      surgeId,
      expiresAt,
      revealAt,
      reserve: i >= live,
    });
  }

  if (!Array.isArray(universe.anomalies)) universe.anomalies = [];
  universe.anomalies.push(...tears);
  universe.lastSurgeAt = new Date(now);
  return { ok: true, surgeId, tears };
}

function settleSurges(universe, now) {
  const out = { expired: 0, revealed: 0, cancelled: 0 };
  const list = universe.anomalies || [];
  const drop = new Set();

  for (const a of list) {
    if (!a.surgeId || !a.reserve || !(ms(a.revealAt) <= now)) continue;
    const revealAt = ms(a.revealAt);
    const sealedInTime = list
      .filter((b) => b.surgeId === a.surgeId && !b.reserve)
      .every((b) => b.resolved && ms(b.resolvedAt) <= revealAt);
    if (sealedInTime) {
      drop.add(a);
      out.cancelled++;
    } else {
      a.reserve = false;
      out.revealed++;
    }
  }

  for (const a of list) {
    if (a.surgeId && !a.resolved && !drop.has(a) && ms(a.expiresAt) <= now) {
      drop.add(a);
      out.expired++;
    }
  }

  if (drop.size > 0) universe.anomalies = list.filter((a) => !drop.has(a));
  return out;
}

module.exports = { SURGE, createSurge, settleSurges, surgeOpen };
