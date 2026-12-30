// utils/travelClock.js
//
// Turns the client's reported mileage into simulation steps.
//
// The client keeps a running total of galactic distance flown (its odometer)
// and reports it with every simulate call. That total is trusted only within
// bounds this file enforces:
//   floor    - you cannot have flown less than the straight line between the
//              last position we saw and this one (limits under-reporting to
//              flying circles in one place)
//   ceiling  - you cannot have flown more than top speed x elapsed time
// Totals only ever go up, so a retried or stale request credits nothing.
// Distance that doesn't yet make a whole step - or steps beyond the per-call
// cap - stays owed and is paid on the next call.
//
// `epoch` counts vessel losses. The vessel-lost route moves the anchor to the
// origin (the respawn point) and bumps it; a report that was already in
// flight carries the old epoch, so it is credited its claim but neither
// floored across the respawn jump nor allowed to move the anchor back out.
//
// Pure over the universe document; the caller saves and marks modified.

const CFG = require("./travelConfig");

const finite = (n) => typeof n === "number" && Number.isFinite(n);

function defaultTravel(uni, now = new Date()) {
  const p = uni?.lastPlayerPosition;
  return {
    odometer: 0,
    accounted: 0,
    position: { x: finite(p?.x) ? p.x : 0, y: finite(p?.y) ? p.y : 0 },
    reportedAt: now,
    epoch: 0,
  };
}

/** A well-formed travel report, or null for anything else (old clients, garbage). */
function parseTravelReport(body) {
  if (!body || typeof body !== "object") return null;
  const { odometer, position, epoch } = body;
  if (!finite(odometer) || odometer < 0) return null;
  if (!position || !finite(position.x) || !finite(position.y)) return null;
  let e = 0;
  if (epoch !== undefined) {
    if (!finite(epoch) || epoch < 0 || !Number.isInteger(epoch)) return null;
    e = epoch;
  }
  return { odometer, position: { x: position.x, y: position.y }, epoch: e };
}

/**
 * Credit one parsed report against uni.travel (created from defaults when
 * missing). Returns { steps, credited, flags: { floored, ceilinged, stale } }.
 */
function creditTravel(uni, report, now = new Date()) {
  const prev = uni.travel && typeof uni.travel === "object" ? uni.travel : defaultTravel(uni, now);
  const travel = {
    odometer: finite(prev.odometer) ? prev.odometer : 0,
    accounted: finite(prev.accounted) ? prev.accounted : 0,
    position: prev.position && finite(prev.position.x) && finite(prev.position.y)
      ? { x: prev.position.x, y: prev.position.y }
      : defaultTravel(uni, now).position,
    reportedAt: prev.reportedAt ? new Date(prev.reportedAt) : now,
    epoch: finite(prev.epoch) ? prev.epoch : 0,
  };
  const flags = { floored: false, ceilinged: false, stale: report.epoch < travel.epoch };

  let credited = Math.max(0, report.odometer - travel.odometer);

  if (!flags.stale) {
    const line = Math.hypot(report.position.x - travel.position.x, report.position.y - travel.position.y);
    if (credited < line) {
      credited = line;
      flags.floored = true;
    }
  }

  const seconds = Math.max(0, (now - travel.reportedAt) / 1000);
  const ceiling = CFG.SPEED_CEILING * seconds + CFG.CEILING_SLACK_UNITS;
  if (credited > ceiling) {
    credited = ceiling;
    flags.ceilinged = true;
  }

  travel.odometer += credited;
  const owed = Math.floor((travel.odometer - travel.accounted) / CFG.UNITS_PER_STEP);
  const steps = Math.max(0, Math.min(owed, CFG.MAX_STEPS_PER_CALL));
  travel.accounted += steps * CFG.UNITS_PER_STEP;

  if (!flags.stale) travel.position = { x: report.position.x, y: report.position.y };
  travel.reportedAt = now;

  uni.travel = travel;
  return { steps, credited, flags };
}

module.exports = { defaultTravel, parseTravelReport, creditTravel };
