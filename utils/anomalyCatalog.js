// utils/anomalyCatalog.js
//
// The twelve anomaly kinds, in catalog order. MIRROR of the client's
// src/components/game/content/anomalyCatalog.js: the ORDER matters, because
// field anomalies draw their type as an index into this list
// (utils/fieldAnomalies.js). Reordering changes every field anomaly in every
// world - update both repos and both golden tables together.
// Spec: docs/superpowers/specs/2027-01-01-anomalies-design.md
const ANOMALY_KINDS = [
  { id: "blackHoleMerger", label: "Black hole merger", category: "gravitational" },
  { id: "darkMatterClump", label: "Dark matter clump", category: "gravitational" },
  { id: "cosmicString", label: "Cosmic string", category: "structural" },
  { id: "supernovaChain", label: "Supernova chain", category: "stellar" },
  { id: "quantumFluctuation", label: "Quantum fluctuation", category: "quantum" },
  { id: "quantumTunneling", label: "Quantum tunneling", category: "quantum" },
  { id: "darkEnergySurge", label: "Dark energy surge", category: "cosmological" },
  { id: "galacticCollision", label: "Galactic collision", category: "structural" },
  { id: "magneticReversal", label: "Magnetic reversal", category: "electromagnetic" },
  { id: "cosmicVoid", label: "Cosmic void", category: "structural" },
  { id: "pulsarGlitch", label: "Pulsar glitch", category: "electromagnetic" },
  { id: "strangelet", label: "Strangelet", category: "quantum" },
];

const KIND_IDS = ANOMALY_KINDS.map((k) => k.id);
const KIND_BY_ID = Object.fromEntries(ANOMALY_KINDS.map((k) => [k.id, k]));

module.exports = { ANOMALY_KINDS, KIND_IDS, KIND_BY_ID };
