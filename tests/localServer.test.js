// tests/localServer.test.js
//
// End to end through the real Express app and Mongoose models, with saves on
// disk instead of in Atlas - the desktop build's whole backend.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startLocalServer, LOCAL_KEY_HEADER } = require("../local/server");
const { LocalStore } = require("../local/localStore");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ev-local-"));
let server;
let token;

async function call(method, route, { body, auth = true, key = true } = {}) {
  const headers = { "content-type": "application/json" };
  if (key) headers[LOCAL_KEY_HEADER] = server.accessKey;
  if (auth && token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${server.port}${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

before(async () => {
  // The routes log every tick; keep test output readable.
  console.log = () => {};
  server = await startLocalServer({ dataDir });
});

after(async () => {
  await server?.close();
});

test("refuses any request without the per-launch key, even with a valid route", async () => {
  const res = await call("POST", "/api/auth/local", { key: false, auth: false });
  assert.equal(res.status, 403);
  const wrong = await fetch(`http://127.0.0.1:${server.port}/api/auth/local`, {
    method: "POST", headers: { [LOCAL_KEY_HEADER]: "0".repeat(server.accessKey.length) },
  });
  assert.equal(wrong.status, 403);
});

test("the local profile is created once and reused", async () => {
  const first = await call("POST", "/api/auth/local", { auth: false });
  assert.equal(first.status, 200);
  assert.equal(first.body.isLocal, true);
  const second = await call("POST", "/api/auth/local", { auth: false });
  assert.equal(second.body.userId, first.body.userId);
  token = second.body.token;

  const profile = await call("GET", "/api/user/profile");
  assert.equal(profile.status, 200);
  assert.equal(profile.body.username, "Warden");
  assert.equal(profile.body.password, undefined, "select('-password') still applies");
});

test("a universe can be created, listed, simulated, surveyed and deleted - and it's on disk", async () => {
  const created = await call("POST", "/api/universe", { body: { name: "Hearth", difficulty: "Beginner" } });
  assert.equal(created.status, 201, created.text);
  const id = created.body.universe._id;

  const list = await call("GET", "/api/universe");
  assert.equal(list.body.universes.length, 1);
  assert.equal(list.body.universes[0].anomalies, undefined, "list omits the heavy arrays");

  const loaded = await call("GET", `/api/universe/${id}`);
  assert.equal(loaded.status, 200);
  assert.equal(loaded.body.universe.name, "Hearth");

  // The away digest is gone: no previous-visit anchors, no visit stamp.
  assert.equal(loaded.body.previousVisit, undefined, "GET no longer returns previousVisit");
  const store = new LocalStore(path.join(dataDir, "db"));
  const onDisk = await store.collection("universes").findOne({});
  assert.equal(String(onDisk._id), id);
  assert.equal(onDisk.lastVisitedAt, undefined, "no visit stamp");

  // An hour away with no travel report: the universe has not moved.
  const Universe = require("../models/Universe");
  await Universe.updateOne({ _id: id }, { $set: { lastSimulatedAt: new Date(Date.now() - 3600e3) } });
  const sim = await call("POST", `/api/universe/${id}/simulate`, { body: { playerPosition: { x: 10, y: 20 } } });
  assert.equal(sim.status, 200, sim.text);
  assert.equal(sim.body.steps, 0, "simulate with no travel report advances nothing even after an hour away");
  const idle = await new LocalStore(path.join(dataDir, "db")).collection("universes").findOne({});
  assert.equal(idle.travel ?? null, null, "no report, no anchor");

  // A first report opens the anchor (0 steps) and is saved with the position.
  const opened = await call("POST", `/api/universe/${id}/simulate`, {
    body: { playerPosition: { x: 10, y: 20 }, travel: { odometer: 0, position: { x: 10, y: 20 }, epoch: 0 } },
  });
  assert.equal(opened.status, 200, opened.text);
  assert.equal(opened.body.steps, 0);
  assert.equal(opened.body.travel.odometer, 0);

  const found = await call("POST", `/api/universe/${id}/discoveries`, {
    body: { discoveries: [{ id: "obj:-3:12:4", name: "EVC 421", category: "galaxy", objectClass: "SBb", location: { x: -2500.5, y: 12100 } }] },
  });
  assert.equal(found.status, 200, found.text);
  assert.deepEqual(found.body.accepted, ["obj:-3:12:4"]);
  assert.ok(found.body.research.points > 0);
  assert.ok(Array.isArray(found.body.daily?.tasks), "the Daily Survey was consulted");

  const again = await call("POST", `/api/universe/${id}/discoveries`, {
    body: { discoveries: [{ id: "obj:-3:12:4", name: "EVC 421", category: "galaxy", objectClass: "SBb", location: { x: -2500.5, y: 12100 } }] },
  });
  assert.deepEqual(again.body.duplicates, ["obj:-3:12:4"]);

  // A fresh store reading the files sees everything the server wrote.
  const reread = await new LocalStore(path.join(dataDir, "db")).collection("universes").findOne({});
  assert.equal(reread.discoveries.length, 1);
  assert.equal(reread.lastPlayerPosition.x, 10);
  // Whether the survey wrote depends on today's contract; when it did, the
  // revision-guarded update must have landed on disk too.
  const user = await new LocalStore(path.join(dataDir, "db")).collection("users").findOne({});
  if (found.body.daily.tasks.some((t) => t.progress > 0)) assert.ok(user.daily?.rev >= 1);

  const removed = await call("DELETE", `/api/universe/${id}`);
  assert.equal(removed.status, 200, removed.text);
  assert.equal(fs.readdirSync(path.join(dataDir, "db", "universes")).filter((f) => f.endsWith(".json")).length, 0);
});

test("a past universe's work echoes into a new one, and pays once", async () => {
  const User = require("../models/User");
  const profile = await call("GET", "/api/user/profile");
  await User.updateOne({ _id: profile.body._id }, {
    $set: { works: [{ id: "art_old", kind: "vault", label: "Seed Vault", note: "keep going", universeId: "gone", universeName: "Ember", placedAt: new Date() }] },
  });

  const created = await call("POST", "/api/universe", { body: { name: "Afterward" } });
  assert.equal(created.status, 201, created.text);
  const id = created.body.universe._id;
  const [echo] = created.body.universe.echoes;
  assert.equal(echo.kind, "remnant");
  assert.equal(echo.source.note, "keep going");

  const claim = { discoveries: [{ id: echo.id, category: "echo", objectClass: "remnant", location: { x: echo.x, y: echo.y } }] };
  const found = await call("POST", `/api/universe/${id}/discoveries`, { body: claim });
  assert.equal(found.status, 200, found.text);
  assert.deepEqual(found.body.accepted, [echo.id]);
  assert.ok(found.body.echoes[0].foundAt, "marked found on the universe");
  assert.deepEqual(found.body.materials, { carbon: 5, oxygen: 4, uranium: 1 });
  assert.equal(found.body.research.points, echo.research);

  const again = await call("POST", `/api/universe/${id}/discoveries`, { body: claim });
  assert.deepEqual(again.body.duplicates, [echo.id]);
  assert.equal(again.body.research.points, echo.research, "no second payment");

  await call("DELETE", `/api/universe/${id}`);
});

test("travel is the clock: reported distance becomes steps, the anchor persists, and vessel-lost bumps the epoch", async () => {
  const created = await call("POST", "/api/universe", { body: { name: "Wayfarer", difficulty: "Intermediate" } });
  assert.equal(created.status, 201, created.text);
  const id = created.body.universe._id;
  const readDisk = () => new LocalStore(path.join(dataDir, "db")).collection("universes").findOne({ name: "Wayfarer" });

  // An anchor at the origin, last heard from an hour ago, so the speed
  // ceiling has room for the 9,000 u below.
  const Universe = require("../models/Universe");
  await Universe.updateOne({ _id: id }, {
    $set: { travel: { odometer: 0, accounted: 0, position: { x: 0, y: 0 }, reportedAt: new Date(Date.now() - 3600e3), epoch: 0 } },
  });

  // simulate credits reported travel as steps and saves the anchor
  const flown = await call("POST", `/api/universe/${id}/simulate`, {
    body: { playerPosition: { x: 9000, y: 0 }, travel: { odometer: 9000, position: { x: 9000, y: 0 }, epoch: 0 } },
  });
  assert.equal(flown.status, 200, flown.text);
  assert.equal(flown.body.steps, 3);
  assert.equal(flown.body.travel.accounted, 9000);
  let disk = await readDisk();
  assert.equal(disk.travel.accounted, 9000);
  assert.equal(disk.travel.position.x, 9000);

  // a 0-step report still saves the travel anchor
  const nudge = await call("POST", `/api/universe/${id}/simulate`, {
    body: { playerPosition: { x: 9500, y: 0 }, travel: { odometer: 9500, position: { x: 9500, y: 0 }, epoch: 0 } },
  });
  assert.equal(nudge.status, 200, nudge.text);
  assert.equal(nudge.body.steps, 0);
  assert.equal(nudge.body.skipped, true);
  disk = await readDisk();
  assert.equal(disk.travel.odometer, 9500);

  // vessel-lost resets the anchor and bumps the epoch
  const lost = await call("POST", `/api/universe/${id}/vessel-lost`);
  assert.equal(lost.status, 200, lost.text);
  assert.equal(lost.body.universe.travel.epoch, 1);
  assert.deepEqual(lost.body.universe.travel.position, { x: 0, y: 0 });
  assert.equal(lost.body.universe.travel.odometer, 9500);
  disk = await readDisk();
  assert.equal(disk.travel.epoch, 1);

  // A garbage report is ignored, not a 500.
  const junk = await call("POST", `/api/universe/${id}/simulate`, { body: { travel: { odometer: "lots" } } });
  assert.equal(junk.status, 200, junk.text);
  assert.equal(junk.body.steps, 0);

  await call("DELETE", `/api/universe/${id}`);
});

test("the dev rewind-visit route is gone, even for an admin", async () => {
  // Non-admins get 404 from every dev route, so promote the profile first.
  const User = require("../models/User");
  const profile = await call("GET", "/api/user/profile");
  await User.updateOne({ _id: profile.body._id }, { $set: { isAdmin: true } });
  try {
    const created = await call("POST", "/api/universe", { body: { name: "Gone" } });
    const id = created.body.universe._id;
    const still = await call("POST", `/api/universe/${id}/dev/grant-research`, { body: { amount: 1 } });
    assert.equal(still.status, 200, "admin can reach a dev route that still exists");
    const res = await call("POST", `/api/universe/${id}/dev/rewind-visit`);
    assert.equal(res.status, 404);
    await call("DELETE", `/api/universe/${id}`);
  } finally {
    await User.updateOne({ _id: profile.body._id }, { $set: { isAdmin: false } });
  }
});

// The Life Comet: a body naming a real world of a real star under this seed.
const seedBody = (seed, overrides = {}) => ({
  galaxyId: "obj:0:0:1",
  starId: "s:1:2:0",
  planetId: `p:${seed}#sys#s:1:2:0:3`,
  planetClass: "terran",
  planetName: "Kepler-4821 d",
  galaxyX: 120,
  galaxyY: -40,
  ...overrides,
});

test("POST seed-life seeds a civ that GET returns", async () => {
  const created = await call("POST", "/api/universe", { body: { name: "Garden" } });
  const { _id: id, seed } = created.body.universe;

  const res = await call("POST", `/api/universe/${id}/seed-life`, { body: seedBody(seed) });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.people, "garden-world");
  assert.ok(res.body.civId);

  const loaded = await call("GET", `/api/universe/${id}`);
  const civ = loaded.body.universe.civilizations.find((c) => c.id === res.body.civId);
  assert.ok(civ, "the seeded people persisted");
  assert.equal(civ.home.planetId, `p:${seed}#sys#s:1:2:0:3`);
  assert.equal(civ.seeded.planetClass, "terran");
  assert.equal(civ.relationship, 0.6);
  assert.equal(loaded.body.universe.metrics.worldsSeeded, 1);
  await call("DELETE", `/api/universe/${id}`);
});

test("POST seed-life refuses the same world twice", async () => {
  const Universe = require("../models/Universe");
  const created = await call("POST", "/api/universe", { body: { name: "Twice" } });
  const { _id: id, seed } = created.body.universe;

  const first = await call("POST", `/api/universe/${id}/seed-life`, { body: seedBody(seed) });
  assert.equal(first.status, 200, first.text);
  // Step past the cooldown, which is checked first, so this proves the
  // one-seeding-per-world rule.
  await Universe.updateOne({ _id: id }, { $set: { eventRewards: { seedLife: Date.now() - 16 * 60 * 1000 } } });

  const again = await call("POST", `/api/universe/${id}/seed-life`, { body: seedBody(seed) });
  assert.equal(again.status, 400);
  assert.equal(again.body.code, "seeded");
  assert.equal(again.body.error, "Life already took hold there");
  await call("DELETE", `/api/universe/${id}`);
});

test("POST seed-life refuses an ended universe", async () => {
  const Universe = require("../models/Universe");
  const created = await call("POST", "/api/universe", { body: { name: "Over" } });
  const { _id: id, seed } = created.body.universe;
  await Universe.updateOne({ _id: id }, { $set: { status: "ended" } });

  const res = await call("POST", `/api/universe/${id}/seed-life`, { body: seedBody(seed) });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "Universe already ended");
  await call("DELETE", `/api/universe/${id}`);
});

test("the token signing key persists in the data folder", () => {
  const secret = fs.readFileSync(path.join(dataDir, "secret.key"), "utf8");
  assert.match(secret, /^[0-9a-f]{96}$/);
});
