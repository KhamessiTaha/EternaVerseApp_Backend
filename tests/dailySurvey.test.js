// tests/dailySurvey.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getChunkWeb } = require("../utils/densityField");
const {
  TEMPLATES, TIER_REWARD, dayKey, prevDay, resetsAt, streakMult, bonusFor,
  generateContract, normalize, applyEvents, liveStreak, view, dailyView, recordDailyProgress,
} = require("../utils/dailySurvey");

const disc = (category, objectClass, x = 0, y = 0, rarity = "common") =>
  ({ kind: "discovery", discovery: { category, objectClass, rarity, location: { x, y } } });
const contain = { kind: "containment" };
const task = (templateId, param) => {
  const t = TEMPLATES.find((x) => x.id === templateId);
  return { templateId, tier: t.tier, param, title: t.title(param), hint: t.hint, target: t.target(param), reward: TIER_REWARD[t.tier] };
};

// ---- days ----------------------------------------------------------------
test("days are UTC calendar days", () => {
  assert.equal(dayKey(new Date("2026-12-24T23:59:59Z")), "2026-12-24");
  assert.equal(dayKey(new Date("2026-12-25T00:00:00Z")), "2026-12-25");
  assert.equal(prevDay("2027-01-01"), "2026-12-31");
  assert.equal(prevDay("2028-03-01"), "2028-02-29");
  assert.equal(resetsAt("2026-12-24"), "2026-12-25T00:00:00.000Z");
});

// ---- the contract ----------------------------------------------------------
test("a contract is one task per tier, stable for a user and day", () => {
  const a = generateContract("user1", "2026-12-24");
  assert.deepEqual(a.map((t) => t.tier), [0, 1, 2]);
  assert.deepEqual(generateContract("user1", "2026-12-24"), a);
  for (const t of a) {
    assert.ok(t.target >= 1 && t.title.length > 5 && t.hint.length > 5);
    assert.equal(t.reward, TIER_REWARD[t.tier]);
  }
});

test("contracts vary across days and users", () => {
  const seen = new Set();
  for (let d = 1; d <= 28; d++) {
    seen.add(generateContract("user1", `2027-02-${String(d).padStart(2, "0")}`).map((t) => t.templateId).join());
  }
  assert.ok(seen.size > 10, `only ${seen.size} distinct contracts in 28 days`);
  const users = new Set(["a", "b", "c", "d", "e", "f"].map((u) =>
    generateContract(u, "2026-12-24").map((t) => `${t.templateId}:${t.param}`).join()));
  assert.ok(users.size > 1, "different players get different contracts on the same day");
});

test("every template is reachable", () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) for (const t of generateContract(`u${i}`, "2026-12-24")) seen.add(t.templateId);
  assert.deepEqual([...seen].sort(), TEMPLATES.map((t) => t.id).sort());
});

// ---- matching ---------------------------------------------------------------
test("each template counts what it says, and nothing else", () => {
  const cases = [
    ["catalog", 6, [disc("galaxy", "Sb"), disc("planet", "rocky")], [contain]],
    ["nebulae", 2, [disc("nebula", "nebula")], [disc("galaxy", "Sb")]],
    ["spirals", 3, [disc("galaxy", "SBb"), disc("galaxy", "Sa")], [disc("galaxy", "E3"), disc("galaxy", "Irr")]],
    ["contain", 2, [contain], [disc("galaxy", "Sb")]],
    ["descend", 2, [disc("star", "G"), disc("planet", "ice")], [disc("galaxy", "Sb")]],
    ["elongated", 2, [disc("galaxy", "E4"), disc("galaxy", "E7")], [disc("galaxy", "E3"), disc("galaxy", "S0")]],
    ["wonder", 1, [disc("wonder", "blazar")], [disc("phenomenon", "quasar")]],
    ["rare", 2, [disc("phenomenon", "merger", 0, 0, "rare"), disc("wonder", "frb", 0, 0, "legendary"), disc("star", "O", 0, 0, "exceptional")],
      [disc("galaxy", "Sb", 0, 0, "uncommon")]],
    ["terran", 1, [disc("planet", "terran", 0, 0, "rare")], [disc("planet", "ocean"), disc("galaxy", "terran")]],
  ];
  for (const [id, param, yes, no] of cases) {
    const t = TEMPLATES.find((x) => x.id === id);
    for (const e of yes) assert.ok(t.matches(e, param, "seed"), `${id} should count ${JSON.stringify(e)}`);
    for (const e of no) assert.ok(!t.matches(e, param, "seed"), `${id} should NOT count ${JSON.stringify(e)}`);
  }
});

test("reach tasks measure from the origin, galactic positions only", () => {
  const far = TEMPLATES.find((x) => x.id === "far");
  assert.ok(far.matches(disc("galaxy", "Sb", 15000, 0), 15));
  assert.ok(far.matches(disc("galaxy", "Sb", -12000, 12000), 15)); // hypot ~ 16.97
  assert.ok(!far.matches(disc("galaxy", "Sb", 14000, 0), 15));
  // A planet's coordinates are system-local - never counts toward reach.
  assert.ok(!far.matches(disc("planet", "rocky", 99000, 0), 15));
});

test("void / cluster tasks read the same cosmic web the client renders", () => {
  const seed = "web-seed";
  const find = (cls) => {
    for (let cx = -60; cx < 60; cx++) for (let cy = -60; cy < 60; cy++) {
      if (getChunkWeb(seed, cx, cy).webClass === cls) return [cx * 1000 + 500, cy * 1000 + 500];
    }
    throw new Error(`no ${cls}`);
  };
  const [vx, vy] = find("void");
  const [kx, ky] = find("cluster");
  const voidT = TEMPLATES.find((x) => x.id === "void");
  const clusterT = TEMPLATES.find((x) => x.id === "cluster");
  assert.ok(voidT.matches(disc("galaxy", "Irr", vx, vy), 2, seed));
  assert.ok(!voidT.matches(disc("galaxy", "Irr", kx, ky), 2, seed));
  assert.ok(clusterT.matches(disc("galaxy", "E1", kx, ky), 5, seed));
  assert.ok(!voidT.matches(disc("star", "G", vx, vy), 2, seed), "stars carry system-local coordinates");
});

// ---- progress, completion, streak --------------------------------------
const contract = [task("catalog", 6), task("descend", 2), task("wonder", 1)];

test("progress counts, caps at target, and pays each task once", () => {
  const s0 = normalize(null, "2026-12-24");
  const r1 = applyEvents(s0, contract, Array(4).fill(disc("galaxy", "Sb")), "s");
  assert.deepEqual(r1.state.progress, [4, 0, 0]);
  assert.equal(r1.reward, 0);

  const r2 = applyEvents(r1.state, contract, Array(5).fill(disc("galaxy", "Sb")), "s");
  assert.deepEqual(r2.state.progress, [6, 0, 0], "capped at the target");
  assert.deepEqual(r2.newlyDone, [0]);
  assert.equal(r2.reward, TIER_REWARD[0]);

  const r3 = applyEvents(r2.state, contract, [disc("galaxy", "Sb")], "s");
  assert.equal(r3.changed, false);
  assert.equal(r3.reward, 0, "a finished task never pays twice");
});

test("finishing all three pays the bonus and starts a streak", () => {
  let s = normalize(null, "2026-12-24");
  const all = [...Array(6).fill(disc("galaxy", "Sb")), disc("star", "G"), disc("planet", "ice"), disc("wonder", "blazar")];
  const r = applyEvents(s, contract, all, "s");
  assert.ok(r.completedNow);
  assert.equal(r.state.streak, 1);
  assert.equal(r.bonus, bonusFor(1));
  assert.equal(r.reward, TIER_REWARD[0] + TIER_REWARD[1] + TIER_REWARD[2] + bonusFor(1));
  assert.equal(r.state.totalCompleted, 1);
  s = r.state;
  // Completing again the same day can't happen (all tasks are capped).
  assert.equal(applyEvents(s, contract, all, "s").completedNow, false);
});

test("consecutive days grow the streak; a missed day resets it", () => {
  const all = [...Array(6).fill(disc("galaxy", "Sb")), disc("star", "G"), disc("planet", "ice"), disc("wonder", "blazar")];
  let s = applyEvents(normalize(null, "2026-12-24"), contract, all, "s").state;
  s = applyEvents(normalize(s, "2026-12-25"), contract, all, "s").state;
  assert.equal(s.streak, 2);
  s = applyEvents(normalize(s, "2026-12-26"), contract, all, "s").state;
  assert.equal(s.streak, 3);
  assert.equal(s.bestStreak, 3);
  // Skip the 27th.
  const late = normalize(s, "2026-12-28");
  assert.equal(liveStreak(late), 0, "the player sees the streak is gone");
  s = applyEvents(late, contract, all, "s").state;
  assert.equal(s.streak, 1);
  assert.equal(s.bestStreak, 3, "best survives");
});

test("the streak multiplier grows 10% a day and caps at double", () => {
  assert.equal(streakMult(1), 1);
  assert.equal(streakMult(4), 1.3);
  assert.equal(streakMult(11), 2);
  assert.equal(streakMult(50), 2);
});

test("a new day starts fresh progress but keeps the streak record", () => {
  const prev = { day: "2026-12-24", progress: [6, 2, 1], completed: true, streak: 5, bestStreak: 9, lastCompletedDay: "2026-12-24", totalCompleted: 12 };
  const s = normalize(prev, "2026-12-25");
  assert.deepEqual(s.progress, [0, 0, 0]);
  assert.equal(s.completed, false);
  assert.equal(liveStreak(s), 5, "yesterday was done: still alive today");
  assert.equal(s.bestStreak, 9);
  assert.equal(view(s, contract).bonus, bonusFor(6), "finishing today would make it 6");
});

test("normalize survives junk", () => {
  const s = normalize({ day: "2026-12-24", progress: ["x", -3, null], streak: "nope" }, "2026-12-24");
  assert.deepEqual(s.progress, [0, 0, 0]);
  assert.equal(s.streak, 0);
});

test("the view reports tasks, reset time and the streak", () => {
  const v = dailyView({ daily: null }, "user1", new Date("2026-12-24T10:00:00Z"));
  assert.equal(v.day, "2026-12-24");
  assert.equal(v.resetsAt, "2026-12-25T00:00:00.000Z");
  assert.equal(v.tasks.length, 3);
  assert.equal(v.streak, 0);
  assert.equal(v.bonus, bonusFor(1));
  assert.ok(v.tasks.every((t) => t.progress === 0 && !t.done));
});

// ---- persistence, with a fake User model -----------------------------------
function fakeUser(daily = null) {
  const doc = { _id: "u1", daily };
  return {
    doc,
    findById: () => ({ select: () => ({ lean: async () => ({ _id: doc._id, daily: doc.daily && JSON.parse(JSON.stringify(doc.daily)) }) }) }),
    async updateOne(filter, update) {
      const want = filter["daily.rev"];
      const have = doc.daily?.rev;
      const ok = typeof want === "object" ? have === undefined : have === want;
      if (!ok) return { modifiedCount: 0 };
      doc.daily = update.$set.daily;
      return { modifiedCount: 1 };
    },
  };
}

test("recordDailyProgress persists progress and pays completions", async () => {
  const User = fakeUser();
  const now = new Date("2026-12-24T12:00:00Z");
  const c = generateContract("u1", "2026-12-24");
  // Find an event that counts for the easy task, whatever it is today.
  const easy = TEMPLATES.find((t) => t.id === c[0].templateId);
  const candidates = [disc("galaxy", "Sb"), disc("galaxy", "SBb"), disc("nebula", "nebula"), contain];
  const e = candidates.find((x) => easy.matches(x, c[0].param, "s"));
  const out = await recordDailyProgress(User, "u1", "s", Array(c[0].target).fill(e), now);
  assert.deepEqual(out.newlyDone, [0]);
  assert.equal(out.reward, TIER_REWARD[0]);
  assert.equal(User.doc.daily.progress[0], c[0].target);
  assert.equal(User.doc.daily.rev, 1);

  const again = await recordDailyProgress(User, "u1", "s", [e], now);
  assert.equal(again.reward, 0);
  assert.equal(User.doc.daily.rev, 1, "no write when nothing changed");
});

test("a racing write is retried, never double-counted", async () => {
  const User = fakeUser();
  const realUpdate = User.updateOne.bind(User);
  let raced = false;
  // The first write loses to a concurrent request that bumped the revision.
  User.updateOne = async (filter, update) => {
    if (!raced) {
      raced = true;
      User.doc.daily = { ...normalize(null, "2026-12-24"), rev: 1 };
      return { modifiedCount: 0 };
    }
    return realUpdate(filter, update);
  };
  const out = await recordDailyProgress(User, "u1", "s", [contain, disc("galaxy", "Sb")], new Date("2026-12-24T12:00:00Z"));
  assert.ok(out);
  assert.equal(User.doc.daily.rev, 2, "re-read the new revision and wrote on top of it");
});

test("no events, no work", async () => {
  assert.equal(await recordDailyProgress(fakeUser(), "u1", "s", []), null);
});
