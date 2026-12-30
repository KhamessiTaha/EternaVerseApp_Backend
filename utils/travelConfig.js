// utils/travelConfig.js
//
// Travel is the clock: the universe advances only when the ship crosses
// galactic space. Mirrored by the frontend's world/travelConfig.js the same
// way researchValues/upgradeCatalog are - this copy decides what is credited.

module.exports = {
  // 3 sectors (CHUNK_SIZE = 1000) of galactic flight = one simulation step,
  // on every difficulty. Difficulty still sets how many years a step is.
  UNITS_PER_STEP: 3000,
  // Steps one request may run; anything owed beyond this carries over to the
  // next call. Never dropped.
  MAX_STEPS_PER_CALL: 40,
  // Over-report ceiling: top speed x elapsed time + slack. The fastest legit
  // combination is ~1,790 u/s; this leaves room for slingshot kicks and dashes.
  SPEED_CEILING: 2600,
  CEILING_SLACK_UNITS: 5000,
};
