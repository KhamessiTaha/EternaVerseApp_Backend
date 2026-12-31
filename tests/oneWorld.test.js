// tests/oneWorld.test.js - one universe at a time: letting it go, and the
// light summary the main menu shows.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { giveUpUniverse, menuSummary, GIVEN_UP } = require("../utils/oneWorld");

const base = () => ({
  _id: "u1",
  name: "Kestrel Reach",
  seed: "KX7-2291",
  difficulty: "Beginner",
  status: "running",
  createdAt: new Date("2026-12-25"),
  currentState: { age: 4.8e9, stabilityIndex: 0.36, cosmicPhase: "stellar_peak" },
  civilizations: [{ id: "a" }, { id: "b", extinct: true }, { id: "c" }],
  legacies: [{ civId: "a" }],
  activeWars: [{ id: "w" }],
  significantEvents: [],
  metrics: {},
  research: {},
  discoveries: [
    { category: "galaxy" },
    { category: "galaxy" },
    { category: "wonder", objectClass: "blazar" },
    { category: "wonder", objectClass: "blazar" },
  ],
});

test("giving up ends a running universe now, with a chronicle", () => {
  const u = base();
  const now = new Date("2026-12-31T10:00:00Z");
  assert.equal(giveUpUniverse(u, now), true);
  assert.equal(u.status, "ended");
  assert.equal(u.endCondition, GIVEN_UP);
  assert.equal(u.chronicle.endCondition, "given-up");
  assert.equal(u.chronicle.endedAt, now);
  assert.equal(u.significantEvents.at(-1).type, "universe_end");
});

test("giving up an ended universe changes nothing", () => {
  const u = { ...base(), status: "ended", endCondition: "heat-death", chronicle: { endCondition: "heat-death" } };
  assert.equal(giveUpUniverse(u), false);
  assert.equal(u.endCondition, "heat-death");
  assert.equal(u.chronicle.endCondition, "heat-death");
});

test("the menu summary of a running universe", () => {
  const s = menuSummary(base());
  assert.equal(s.id, "u1");
  assert.equal(s.name, "Kestrel Reach");
  assert.deepEqual(s.peoples, { count: 2, ascended: 1 });
  assert.equal(s.wars, 1);
  assert.equal(s.galaxiesCharted, 2);
  assert.deepEqual(s.wondersFound, ["blazar"]);
  assert.equal(s.age, 4.8e9);
  assert.equal(s.stability, 0.36);
  assert.equal(s.phase, "stellar_peak");
  assert.equal(s.ended, null);
  assert.equal(s.shareCode, "KX7-2291");
});

test("the summary carries what the menu's Eye needs: the chosen people and who ascended", () => {
  const s = menuSummary({ ...base(), chosenCivId: "c", civilizations: [{ id: "a" }, { id: "c", kardashev: 0.4 }] });
  assert.equal(s.chosenCivId, "c");
  assert.deepEqual(s.chosenCiv, { id: "c", kardashev: 0.4 });
  assert.deepEqual(s.legacyIds, ["a"]);
  assert.equal(menuSummary(base()).chosenCiv, null);
});

test("the menu summary of an ended universe carries its record", () => {
  const u = base();
  giveUpUniverse(u, new Date("2026-12-31"));
  const s = menuSummary(u);
  assert.equal(s.status, "ended");
  assert.equal(s.ended.endCondition, "given-up");
  assert.equal(s.ended.finalAgeGyr, 4.8);
  assert.equal(s.ended.ascended, 1);
  assert.equal(menuSummary(null), null);
});
