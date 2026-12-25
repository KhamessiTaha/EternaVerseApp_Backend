// utils/wonderSets.js
//
// Wonder SETS: the twelve Wonders (utils/wonders.js) grouped into four
// collections of three. Each set lives mostly in ONE part of the cosmic web -
// clusters, filaments, voids - so finishing one means going somewhere you
// haven't been, on purpose. That's the point: the collection is a map of
// where to hunt next.
//
// The server is authoritative for the bonus. A set completes when every member
// is in research.classesDiscovered (which never evicts, unlike discoveries),
// and pays exactly once: classes only ever get ADDED, so "complete after this
// batch but not before it" can only be true once per set per universe.
//
// The frontend mirrors ids, labels, members and bonuses in world/wonderSets.js
// for display; tests/wonderSets.test.js pins them.
const { WONDER_IDS } = require("./wonders");

const WONDER_SETS = [
  {
    id: "heavySky", label: "The Heavy Sky", bonus: 450,
    members: ["einsteinRing", "bulletCluster", "bhBinary"],
  },
  {
    id: "deadStars", label: "Dead Stars Singing", bonus: 350,
    members: ["magnetar", "pulsar", "frb"],
  },
  {
    id: "riversOfLight", label: "Rivers of Light", bonus: 350,
    members: ["blazar", "stellarStream", "lymanBlob"],
  },
  {
    id: "quietPlaces", label: "The Quiet Places", bonus: 300,
    members: ["voidGalaxy", "ringGalaxy", "greenPea"],
  },
];

/** Every Wonder kind, all four sets. */
const GRAND_SET = { id: "cosmicAtlas", label: "The Cosmic Atlas", bonus: 1200, members: WONDER_IDS };

const isComplete = (set, classes) => set.members.every((m) => classes.has(m));

/** The sets (and the grand set) complete for this class list. */
function completedSets(classList) {
  const classes = new Set(classList || []);
  return [...WONDER_SETS, GRAND_SET].filter((s) => isComplete(s, classes));
}

/**
 * Sets this batch completed: complete with `after`, not with `before`.
 * Returns [{ id, label, bonus }] in catalog order, the grand set last.
 */
function newlyCompletedSets(before, after) {
  const was = new Set(completedSets(before).map((s) => s.id));
  return completedSets(after)
    .filter((s) => !was.has(s.id))
    .map(({ id, label, bonus }) => ({ id, label, bonus }));
}

module.exports = { WONDER_SETS, GRAND_SET, completedSets, newlyCompletedSets };
