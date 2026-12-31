// utils/oneWorld.js
//
// One universe at a time. An account holds a single universe: running, or
// ended and waiting to be erased. The world dies; the Warden remembers (the
// account's fallen, pantheon and works outlive it - see utils/echoes.js).
//
// Two rules live here, both pure so they can be tested without a database:
//   giveUpUniverse - the player lets the universe go: it ends now, through the
//                    same record a natural end writes (event + chronicle).
//   menuSummary    - what the main menu shows of it, without loading the
//                    client the whole document.
const { buildChronicle } = require("./chronicle");
const { recordEvent } = require("./eventLog");
const { codeForSeed } = require("./seedCode");

const GIVEN_UP = "given-up";

const touch = (uni, path) => {
  if (typeof uni.markModified === "function") uni.markModified(path);
};

/**
 * End a running universe now. Returns true when it ended it, false (and
 * changes nothing) when it had already ended - so a retried request is safe.
 */
function giveUpUniverse(uni, now = new Date()) {
  if (!uni || uni.status === "ended") return false;
  uni.status = "ended";
  uni.endCondition = GIVEN_UP;
  uni.endReason = "The Warden let it go.";
  recordEvent(uni, { type: "universe_end", description: uni.endReason });
  // Same moment as a natural end: frozen while the arrays still describe it.
  uni.chronicle = buildChronicle(uni, now);
  touch(uni, "chronicle");
  touch(uni, "significantEvents");
  uni.lastModified = now;
  return true;
}

/** The universe as the main menu sees it, or null when there is none. */
function menuSummary(uni) {
  if (!uni) return null;
  const cs = uni.currentState || {};
  const discoveries = uni.discoveries || [];
  const wonders = [...new Set(
    discoveries.filter((d) => d?.category === "wonder" && d.objectClass).map((d) => d.objectClass),
  )];
  const c = uni.status === "ended" ? uni.chronicle || {} : null;

  return {
    id: String(uni._id),
    name: uni.name,
    status: uni.status,
    difficulty: uni.difficulty || null,
    shareCode: codeForSeed(uni.seed).code,
    createdAt: uni.createdAt || null,
    age: cs.age || 0,
    stability: cs.stabilityIndex ?? 1,
    phase: cs.cosmicPhase || null,
    peoples: {
      count: (uni.civilizations || []).filter((x) => x && !x.extinct).length,
      ascended: (uni.legacies || []).length,
    },
    wars: (uni.activeWars || []).length,
    // The menu's Eye lights its iris from the chosen people's climb, as the
    // HUD's does (client curator/mind.js irisState) - so it gets that one civ.
    chosenCivId: uni.chosenCivId || null,
    chosenCiv: (uni.chosenCivId && (uni.civilizations || []).find((x) => x?.id === uni.chosenCivId)) || null,
    legacyIds: (uni.legacies || []).map((l) => l?.civId).filter(Boolean),
    galaxiesCharted: discoveries.filter((d) => d?.category === "galaxy").length,
    wondersFound: wonders,
    ended: c ? {
      endCondition: c.endCondition || uni.endCondition || null,
      endedAt: c.endedAt || null,
      finalAgeGyr: c.finalAgeGyr ?? Math.round((cs.age || 0) / 1e8) / 10,
      civilizationsMet: c.civilizationsMet || 0,
      ascended: (c.ascended || []).length,
    } : null,
  };
}

module.exports = { GIVEN_UP, giveUpUniverse, menuSummary };
