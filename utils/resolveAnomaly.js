// utils/resolveAnomaly.js
//
// Seal any anomaly, whatever its origin. One path, server-verified, one reward
// rule (utils/anomalyRewards.js). Spec: docs/superpowers/specs/2027-01-01-anomalies-design.md
//
// The id says where to look:
//   f:<cx>:<cy>:<i>  a field anomaly - re-derived from the seed
//                    (utils/fieldAnomalies.js), deduped in universe.sealedField
//   first-light      the tutorial anomaly - paid once, also recorded in sealedField
//   anything else    a stored anomaly (a flare or a surge tear) in universe.anomalies
//
// Field anomalies and First Light are dormant; stored ones are awake.
const { fieldAnomalyById, FIELD_PRESENCE_CAP, FIELD_ID_RE } = require("./fieldAnomalies");
const { KIND_BY_ID } = require("./anomalyCatalog");
const { anomalyReward, applyReward } = require("./anomalyRewards");

const SEALED_FIELD_CAP = 4000;
const FIRST_LIGHT_ID = "first-light";

const notFound = { ok: false, status: 400, reason: "not found" };
const duplicate = { ok: false, status: 409, reason: "already resolved", duplicate: true };

function remember(universe, id) {
  if (!Array.isArray(universe.sealedField)) universe.sealedField = [];
  universe.sealedField.push(id);
  if (universe.sealedField.length > SEALED_FIELD_CAP) {
    universe.sealedField.splice(0, universe.sealedField.length - SEALED_FIELD_CAP);
  }
}

function findTarget(universe, id, now) {
  if (id === FIRST_LIGHT_ID || FIELD_ID_RE.test(id)) {
    if ((universe.sealedField || []).includes(id)) return duplicate;
    if (id === FIRST_LIGHT_ID) {
      return { dormant: { id, type: "blackHoleMerger", category: KIND_BY_ID.blackHoleMerger.category, severity: 1 } };
    }
    const f = fieldAnomalyById(universe.seed, id);
    if (!f || !(f.presence < FIELD_PRESENCE_CAP)) return notFound;
    return { dormant: f };
  }

  const stored = (universe.anomalies || []).find((a) => a.id === id);
  if (!stored) return notFound;
  if (stored.resolved) return duplicate;
  if (stored.reserve) return notFound;
  if (stored.expiresAt && new Date(stored.expiresAt).getTime() <= now) {
    return { ok: false, status: 400, reason: "expired" };
  }
  return { stored };
}

function resolveAnyAnomaly(universe, { anomalyId, accuracy, multiplier = 1, now = Date.now() }) {
  const id = String(anomalyId ?? "");
  if (!id) return notFound;
  const target = findTarget(universe, id, now);
  if (target.ok === false) return target;

  const awake = Boolean(target.stored);
  const a = target.stored || target.dormant;
  // An escalated anomaly pays and refills on the severity it spawned with:
  // left alone it drained more and got harder to seal, and waiting must not
  // be worth more than going.
  const result = anomalyReward({ severity: a.baseSeverity ?? a.severity, awake, accuracy, multiplier });

  if (awake) {
    a.resolved = true;
    a.resolvedAt = new Date(now);
  } else {
    remember(universe, id);
  }
  applyReward(universe, result);

  return {
    ok: true,
    anomaly: {
      id,
      type: a.type,
      category: a.category,
      severity: Math.max(1, Math.min(5, Math.floor(a.severity || 1))),
      awake,
      origin: awake ? a.origin || "flare" : "field",
    },
    reward: result.reward,
    stabilityBoost: result.stabilityBoost,
    entropyReduction: result.entropyReduction,
    performanceMultiplier: result.performanceMultiplier,
    accuracy: typeof accuracy === "number" && Number.isFinite(accuracy) ? Math.max(0, Math.min(100, accuracy)) : null,
  };
}

module.exports = { resolveAnyAnomaly, SEALED_FIELD_CAP, FIRST_LIGHT_ID };
