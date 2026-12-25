// tests/wonderSets.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { WONDER_SETS, GRAND_SET, completedSets, newlyCompletedSets } = require("../utils/wonderSets");
const { WONDER_IDS } = require("../utils/wonders");
const { evaluate } = require("../utils/achievements");

test("sets partition the twelve Wonders exactly: every kind in one set, no strays", () => {
  const members = WONDER_SETS.flatMap((s) => s.members);
  assert.equal(members.length, WONDER_IDS.length);
  assert.deepEqual([...members].sort(), [...WONDER_IDS].sort());
  assert.equal(new Set(WONDER_SETS.map((s) => s.id)).size, WONDER_SETS.length);
  assert.deepEqual(GRAND_SET.members, WONDER_IDS);
});

// Pinned: the frontend's world/wonderSets.js mirrors this for display, and
// its test pins the same table.
test("set table is pinned (mirrored by the client)", () => {
  assert.deepEqual(
    WONDER_SETS.map((s) => [s.id, s.bonus, s.members.join(",")]),
    [
      ["heavySky", 450, "einsteinRing,bulletCluster,bhBinary"],
      ["deadStars", 350, "magnetar,pulsar,frb"],
      ["riversOfLight", 350, "blazar,stellarStream,lymanBlob"],
      ["quietPlaces", 300, "voidGalaxy,ringGalaxy,greenPea"],
    ],
  );
  assert.equal(GRAND_SET.bonus, 1200);
});

test("completedSets: needs every member; ordinary classes are ignored", () => {
  assert.deepEqual(completedSets(["Sb", "einsteinRing", "bulletCluster"]), []);
  assert.deepEqual(completedSets(["einsteinRing", "bulletCluster", "bhBinary", "Sb"]).map((s) => s.id), ["heavySky"]);
  assert.deepEqual(completedSets(undefined), []);
});

test("newlyCompletedSets: pays only the batch that completes a set", () => {
  const two = ["magnetar", "pulsar"];
  const three = [...two, "frb"];
  assert.deepEqual(newlyCompletedSets(two, three), [{ id: "deadStars", label: "Dead Stars Singing", bonus: 350 }]);
  // Already complete before: nothing new, however often it's asked.
  assert.deepEqual(newlyCompletedSets(three, [...three, "Sb"]), []);
  // One batch can complete two sets at once.
  const both = newlyCompletedSets([], ["magnetar", "pulsar", "frb", "voidGalaxy", "ringGalaxy", "greenPea"]);
  assert.deepEqual(both.map((s) => s.id), ["deadStars", "quietPlaces"]);
});

test("the last Wonder completes its set AND the Cosmic Atlas, grand set last", () => {
  const eleven = WONDER_IDS.slice(0, -1);
  const out = newlyCompletedSets(eleven, WONDER_IDS);
  assert.deepEqual(out.map((s) => s.id), ["quietPlaces", "cosmicAtlas"]);
});

test("achievements: Set Collector on the first set, The Cosmic Atlas on all twelve", () => {
  const uni = (classes) => ({ research: { classesDiscovered: classes } });
  assert.equal(evaluate(uni(["magnetar", "pulsar", "blazar"])).has("set-collector"), false);
  assert.equal(evaluate(uni(["magnetar", "pulsar", "frb"])).has("set-collector"), true);
  assert.equal(evaluate(uni(WONDER_IDS.slice(0, -1))).has("cosmic-atlas"), false);
  assert.equal(evaluate(uni(WONDER_IDS)).has("cosmic-atlas"), true);
});
