// tests/travelClock.test.js
//
// Travel is the clock: the universe advances one step per 3,000 units of
// galactic flight, reported by the client and checked here (floor = the
// straight line between reports, ceiling = top speed x time).
const test = require("node:test");
const assert = require("node:assert/strict");
const { creditTravel, parseTravelReport, defaultTravel } = require("../utils/travelClock");
const cfg = require("../utils/travelConfig");

const T0 = new Date("2026-12-29T12:00:00Z");
const after = (s, from = T0) => new Date(from.getTime() + s * 1000);
const makeUni = (extra = {}) => ({ lastPlayerPosition: { x: 0, y: 0 }, travel: null, ...extra });
const report = (odometer, x, y = 0, epoch = 0) => ({ odometer, position: { x, y }, epoch });
// Start every universe's clock at T0 so elapsed time is exact.
const seeded = (extra) => {
  const uni = makeUni(extra);
  uni.travel = defaultTravel(uni, T0);
  return uni;
};

test("3,000 units of flight is one step, and the leftover carries over", () => {
  const uni = seeded();
  const a = creditTravel(uni, report(7500, 7500), after(10));
  assert.equal(a.steps, 2);
  assert.equal(uni.travel.accounted, 6000);
  assert.equal(uni.travel.odometer, 7500);

  const b = creditTravel(uni, report(9000, 9000), after(20));
  assert.equal(b.steps, 1);
  assert.equal(uni.travel.accounted, 9000);
});

test("a total that goes backwards credits nothing", () => {
  const uni = seeded();
  creditTravel(uni, report(7500, 7500), after(10));
  const r = creditTravel(uni, report(6000, 7500), after(11));
  assert.equal(r.steps, 0);
  assert.equal(r.credited, 0);
  assert.equal(uni.travel.odometer, 7500);
});

test("a claim shorter than the straight line is floored to it", () => {
  const uni = seeded();
  const r = creditTravel(uni, report(1000, 6000), after(10));
  assert.equal(r.credited, 6000);
  assert.equal(r.flags.floored, true);
  assert.equal(r.steps, 2);
});

test("a claim faster than the ship can fly is ceilinged", () => {
  const uni = seeded();
  const r = creditTravel(uni, report(1e9, 0), after(10));
  assert.equal(r.credited, cfg.SPEED_CEILING * 10 + cfg.CEILING_SLACK_UNITS);
  assert.equal(r.flags.ceilinged, true);
});

test("steps beyond 40 per call carry over", () => {
  const uni = seeded();
  const a = creditTravel(uni, report(150000, 150000), after(100));
  assert.equal(a.steps, 40);
  assert.equal(uni.travel.accounted, 120000);
  const b = creditTravel(uni, report(150000, 150000), after(101));
  assert.equal(b.steps, 10);
});

test("a universe without travel gets defaults", () => {
  const uni = makeUni({ lastPlayerPosition: { x: 500, y: -200 } });
  const r = creditTravel(uni, report(0, 500, -200), T0);
  assert.equal(r.credited, 0, "the anchor defaulted to lastPlayerPosition");
  assert.equal(uni.travel.odometer, 0);
  assert.equal(uni.travel.accounted, 0);
  assert.equal(uni.travel.epoch, 0);
});

test("a stale-epoch report is credited its claim but not floored and does not move the anchor", () => {
  const uni = seeded();
  uni.travel.epoch = 1;
  const r = creditTravel(uni, report(3000, 90000, 0, 0), after(10));
  assert.equal(r.credited, 3000);
  assert.equal(r.flags.stale, true);
  assert.equal(r.flags.floored, false);
  assert.deepEqual(uni.travel.position, { x: 0, y: 0 });
});

test("parseTravelReport rejects garbage", () => {
  for (const bad of [
    null, {}, { odometer: NaN, position: { x: 0, y: 0 } },
    { odometer: -1, position: { x: 0, y: 0 } },
    { odometer: "5", position: { x: 0, y: 0 } },
    { odometer: 5, position: { x: "a", y: 0 } },
  ]) {
    assert.equal(parseTravelReport(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(parseTravelReport({ odometer: 5, position: { x: 1, y: 2 } }), {
    odometer: 5, position: { x: 1, y: 2 }, epoch: 0,
  });
});
