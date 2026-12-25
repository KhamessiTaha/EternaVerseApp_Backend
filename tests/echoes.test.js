// tests/echoes.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildEchoes, echoCandidates, selectEchoes, placeEcho, verifyEchoClaim, recordFallen,
  remnantMaterials, MAX_ECHOES, MAX_FALLEN, MIN_DIST, MAX_DIST, LEAD_RADIUS,
} = require("../utils/echoes");

const day = (n) => new Date(Date.UTC(2026, 0, 1 + n));
const account = {
  pantheon: [
    { civId: "c1", designation: "The Vael", universeId: "u1", universeName: "First Light", ascendedAt: day(1) },
    { civId: "c2", designation: "Here-born", universeId: "here", universeName: "Now", ascendedAt: day(9) },
  ],
  works: [
    { id: "art_1", kind: "beacon", label: "Beacon", note: "for whoever comes next", universeId: "u1", universeName: "First Light", placedAt: day(2) },
    { id: "art_2", kind: "nope", label: "???", universeId: "u1", placedAt: day(3) },
  ],
  fallen: [{ universeId: "u1", name: "First Light", endCondition: "heat-death", finalAgeGyr: 41.2, endedAt: day(4) }],
};

test("echoes come from the pantheon, works and fallen - never from the universe itself", () => {
  const cands = echoCandidates(account, "here");
  assert.deepEqual(cands.map((c) => c.kind).sort(), ["ascendant", "elegy", "remnant"]);
  assert.ok(!cands.some((c) => c.source.designation === "Here-born"), "this universe's own ascension isn't an echo");
  assert.ok(!cands.some((c) => c.key === "rem:art_2"), "unknown artifact kinds are skipped");
  const remnant = cands.find((c) => c.kind === "remnant");
  assert.equal(remnant.source.note, "for whoever comes next", "the player's own words carry across");
  assert.deepEqual(remnant.materials, remnantMaterials("beacon"));
});

test("a remnant returns half of what it cost, rounded up", () => {
  assert.deepEqual(remnantMaterials("beacon"), { iron: 3, carbon: 2 });
  assert.deepEqual(remnantMaterials("vault"), { carbon: 5, oxygen: 4, uranium: 1 });
  assert.equal(remnantMaterials("nope"), null);
});

test("selection caps at six, two of each kind before any kind gets a third", () => {
  const many = [
    ...Array.from({ length: 10 }, (_, i) => ({ kind: "remnant", key: `rem:${i}`, at: 100 + i })),
    { kind: "ascendant", key: "asc:a", at: 1 },
    { kind: "elegy", key: "ele:a", at: 2 },
    { kind: "elegy", key: "ele:b", at: 3 },
  ];
  const picked = selectEchoes(many);
  assert.equal(picked.length, MAX_ECHOES);
  const kinds = picked.map((p) => p.kind);
  assert.equal(kinds.filter((k) => k === "ascendant").length, 1);
  assert.equal(kinds.filter((k) => k === "elegy").length, 2);
  assert.equal(kinds.filter((k) => k === "remnant").length, 3);
  // The newest remnants are the ones kept.
  assert.ok(picked.some((p) => p.key === "rem:9") && !picked.some((p) => p.key === "rem:0"));
});

test("placement is deterministic per universe, in range, and the echo is inside its lead circle", () => {
  const a = placeEcho("seed-a", "ele:u1");
  assert.deepEqual(placeEcho("seed-a", "ele:u1"), a);
  assert.notDeepEqual(placeEcho("seed-b", "ele:u1"), a, "a different universe hides it elsewhere");
  for (let i = 0; i < 200; i++) {
    const p = placeEcho(`s${i}`, `k${i}`);
    const d = Math.hypot(p.x, p.y);
    assert.ok(d >= MIN_DIST - 1e-6 && d <= MAX_DIST + 1e-6, `distance ${d}`);
    assert.ok(Math.hypot(p.x - p.lead.x, p.y - p.lead.y) < LEAD_RADIUS * 0.61);
  }
});

test("buildEchoes gives stable ids and everything the client needs to render and narrate", () => {
  const echoes = buildEchoes("seed", account, "here");
  assert.equal(echoes.length, 3);
  assert.deepEqual(buildEchoes("seed", account, "here").map((e) => e.id), echoes.map((e) => e.id));
  for (const e of echoes) {
    assert.match(e.id, /^echo:[0-9a-f]{12}$/);
    assert.ok(e.research > 0);
    assert.equal(e.foundAt, null);
    assert.ok(Number.isFinite(e.x) && Number.isFinite(e.lead.r));
  }
  assert.equal(echoes.find((e) => e.kind === "elegy").source.universeName, "First Light");
});

test("claims are verified against the stored list: right kind, right place, once", () => {
  const universe = { echoes: buildEchoes("seed", account, "here") };
  const e = universe.echoes[0];
  const claim = { id: e.id, objectClass: e.kind, location: { x: e.x, y: e.y } };

  assert.equal(verifyEchoClaim(universe, claim).echo.id, e.id);
  assert.equal(verifyEchoClaim(universe, { ...claim, objectClass: "elsewhere" }), null);
  assert.equal(verifyEchoClaim(universe, { ...claim, location: { x: e.x + 50, y: e.y } }), null);
  assert.equal(verifyEchoClaim(universe, { ...claim, id: "echo:000000000000" }), null);
  assert.equal(verifyEchoClaim({}, claim), null);

  e.foundAt = new Date();
  assert.deepEqual(verifyEchoClaim(universe, claim), { duplicate: true });
});

test("the account records each fallen universe once, newest first, capped", () => {
  const uni = (i) => ({ _id: `u${i}`, name: `U${i}`, endCondition: "big-rip", chronicle: { endedAt: day(i), finalAgeGyr: i, ascended: [{}, {}] } });
  let fallen = [];
  for (let i = 0; i < MAX_FALLEN + 5; i++) fallen = recordFallen(fallen, uni(i)).fallen;
  assert.equal(fallen.length, MAX_FALLEN);
  assert.equal(fallen[0].universeId, `u${MAX_FALLEN + 4}`);
  assert.equal(fallen[0].ascended, 2);

  const again = recordFallen(fallen, uni(MAX_FALLEN + 4));
  assert.equal(again.added, null);
  assert.equal(again.fallen, fallen, "no change means the same array, so the caller skips the write");
});
