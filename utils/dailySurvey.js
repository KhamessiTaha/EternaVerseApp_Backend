// utils/dailySurvey.js
//
// THE DAILY SURVEY: one contract per account per UTC day - three exploration
// tasks (easy / medium / hard) - and a day-streak that grows the bonus for
// finishing all three. It exists to give a player a reason to come back
// TOMORROW, which nothing else in the game did.
//
// Design rules:
//  - The contract is DERIVED, never stored: seedrandom(userId + day). Same
//    contract on every device and in every universe; nothing to migrate when
//    the templates change. Only progress is persisted (User.daily).
//  - Progress is counted ONLY from things the server already accepted: newly
//    accepted discoveries (after dedup and validation) and resolved anomalies.
//    The client never reports progress, so it can't fake it.
//  - Location tasks (void / cluster / far out) read the discovery's position
//    through the same cosmic-web field the client renders, and only for
//    galactic-scale categories - stars and planets carry system-local
//    coordinates, which mean nothing on the galactic map.
//  - Rewards are paid in RP into the universe where the task was completed,
//    the moment it completes. No claim button: friction is the enemy of a
//    daily habit.
const seedrandom = require("seedrandom");
const { getChunkWeb } = require("./densityField");

const CHUNK_SIZE = 1000;
const DAY_MS = 86400000;

const TIER_REWARD = [40, 80, 150];
const COMPLETE_BONUS = 120;
const STREAK_STEP = 0.1;   // +10% completion bonus per consecutive day...
const STREAK_CAP = 2;      // ...up to double

// Categories whose location is a GALACTIC position.
const GALACTIC = new Set(["galaxy", "nebula", "phenomenon", "wonder", "anomaly"]);
const SPIRALS = new Set(["Sa", "Sb", "Sc", "SBa", "SBb", "SBc"]);
const ELONGATED = new Set(["E4", "E5", "E6", "E7"]);
const RARE_PLUS = new Set(["rare", "exceptional", "legendary"]);

const isDiscovery = (e) => e?.kind === "discovery" && e.discovery;
const reachOf = (d) => Math.hypot(d.location?.x || 0, d.location?.y || 0) / CHUNK_SIZE;
const webOf = (d, seed) => getChunkWeb(
  `${seed}`,
  Math.floor((d.location?.x || 0) / CHUNK_SIZE),
  Math.floor((d.location?.y || 0) / CHUNK_SIZE),
).webClass;
const galactic = (d) => GALACTIC.has(d.category);

/**
 * Templates. `params` are the per-day choices; `target(p)` how many events
 * complete the task; `matches(event, p, seed)` whether one event counts.
 */
const TEMPLATES = [
  // ---- tier 0: easy - a warm-up you can finish in a few minutes ----------
  {
    id: "catalog", tier: 0, params: [6, 8, 10], target: (n) => n,
    title: (n) => `Catalogue ${n} objects`,
    hint: "Anything you scan [V] counts.",
    matches: (e) => isDiscovery(e),
  },
  {
    id: "nebulae", tier: 0, params: [2, 3], target: (n) => n,
    title: (n) => `Catalogue ${n} emission nebulae`,
    hint: "The glowing gas clouds between galaxies.",
    matches: (e) => isDiscovery(e) && e.discovery.category === "nebula",
  },
  {
    id: "spirals", tier: 0, params: [3, 4], target: (n) => n,
    title: (n) => `Catalogue ${n} spiral galaxies`,
    hint: "Barred or not - Sa through SBc.",
    matches: (e) => isDiscovery(e) && SPIRALS.has(e.discovery.objectClass),
  },
  {
    id: "contain", tier: 0, params: [2, 3], target: (n) => n,
    title: (n) => `Contain ${n} anomalies`,
    hint: "Critical or field anomalies - [F] to resolve.",
    matches: (e) => e?.kind === "containment",
  },

  // ---- tier 1: medium - go somewhere specific ----------------------------
  {
    id: "void", tier: 1, params: [2, 3], target: (n) => n,
    title: (n) => `Catalogue ${n} objects inside a cosmic void`,
    hint: "Voids are the dark, near-empty stretches of the web. Little lives there - look hard.",
    matches: (e, _p, seed) => isDiscovery(e) && galactic(e.discovery) && webOf(e.discovery, seed) === "void",
  },
  {
    id: "cluster", tier: 1, params: [5, 6], target: (n) => n,
    title: (n) => `Catalogue ${n} objects inside a galaxy cluster`,
    hint: "Clusters are the crowded, bright knots of the cosmic web.",
    matches: (e, _p, seed) => isDiscovery(e) && galactic(e.discovery) && webOf(e.discovery, seed) === "cluster",
  },
  {
    id: "far", tier: 1, params: [15, 20, 25], target: () => 1,
    title: (n) => `Catalogue something ${n}+ sectors from the origin`,
    hint: "Head out. The full map [M] shows how far you've charted.",
    matches: (e, n) => isDiscovery(e) && galactic(e.discovery) && reachOf(e.discovery) >= n,
  },
  {
    id: "descend", tier: 1, params: [2, 3], target: (n) => n,
    title: (n) => `Catalogue ${n} stars or planets`,
    hint: "Fly into a galaxy and press [ENTER] to descend.",
    matches: (e) => isDiscovery(e) && (e.discovery.category === "star" || e.discovery.category === "planet"),
  },
  {
    id: "elongated", tier: 1, params: [2], target: (n) => n,
    title: (n) => `Catalogue ${n} elongated ellipticals (E4–E7)`,
    hint: "The flattest ellipses. Call the class by eye before the scan finishes.",
    matches: (e) => isDiscovery(e) && ELONGATED.has(e.discovery.objectClass),
  },

  // ---- tier 2: hard - the day's real hunt ---------------------------------
  {
    id: "wonder", tier: 2, params: [1], target: () => 1,
    title: () => "Find a Wonder",
    hint: "Listen for a signal, then Deep Sweep [E] until it locks.",
    matches: (e) => isDiscovery(e) && e.discovery.category === "wonder",
  },
  {
    id: "rare", tier: 2, params: [2, 3], target: (n) => n,
    title: (n) => `Catalogue ${n} rare-or-better objects`,
    hint: "Quasars, mergers, B- and O-type stars, terran worlds, Wonders...",
    matches: (e) => isDiscovery(e) && RARE_PLUS.has(e.discovery.rarity),
  },
  {
    id: "terran", tier: 2, params: [1], target: () => 1,
    title: () => "Find a terran world",
    hint: "Descend into star systems [ENTER]. Maybe one planet in sixteen is terran.",
    matches: (e) => isDiscovery(e) && e.discovery.category === "planet" && e.discovery.objectClass === "terran",
  },
  {
    id: "deep", tier: 2, params: [30, 40], target: () => 3,
    title: (n) => `Catalogue 3 objects ${n}+ sectors out`,
    hint: "A long haul. Boost [SHIFT], and use gravity slings on the way.",
    matches: (e, n) => isDiscovery(e) && galactic(e.discovery) && reachOf(e.discovery) >= n,
  },
];
const BY_ID = Object.fromEntries(TEMPLATES.map((t) => [t.id, t]));

// ---- days --------------------------------------------------------------
const dayKey = (date = new Date()) => new Date(date).toISOString().slice(0, 10);
const prevDay = (key) => dayKey(Date.parse(`${key}T00:00:00Z`) - DAY_MS);
const resetsAt = (key) => new Date(Date.parse(`${key}T00:00:00Z`) + DAY_MS).toISOString();

const streakMult = (streak) => Math.min(STREAK_CAP, 1 + STREAK_STEP * Math.max(0, streak - 1));
const bonusFor = (streak) => Math.round(COMPLETE_BONUS * streakMult(streak));

/** The day's three tasks: one per tier, chosen from userId + day. */
function generateContract(userId, day) {
  const rng = seedrandom(`daily#${userId}#${day}`);
  return [0, 1, 2].map((tier) => {
    const pool = TEMPLATES.filter((t) => t.tier === tier);
    const t = pool[Math.floor(rng() * pool.length)];
    const param = t.params[Math.floor(rng() * t.params.length)];
    return {
      templateId: t.id,
      tier,
      param,
      title: t.title(param),
      hint: t.hint,
      target: t.target(param),
      reward: TIER_REWARD[tier],
    };
  });
}

/** Stored state for `today`, rolling a stale day over (streak fields carry). */
function normalize(raw, today) {
  const base = {
    day: today,
    progress: [0, 0, 0],
    completed: false,
    streak: Number(raw?.streak) || 0,
    bestStreak: Number(raw?.bestStreak) || 0,
    lastCompletedDay: typeof raw?.lastCompletedDay === "string" ? raw.lastCompletedDay : null,
    totalCompleted: Number(raw?.totalCompleted) || 0,
  };
  if (!raw || raw.day !== today) return base;
  const progress = Array.isArray(raw.progress) ? raw.progress : [];
  return {
    ...base,
    progress: [0, 1, 2].map((i) => Math.max(0, Number(progress[i]) || 0)),
    completed: !!raw.completed,
  };
}

/**
 * Apply accepted events to the day's state. Pure.
 * @returns {{ state, changed, newlyDone: number[], completedNow, reward, bonus }}
 */
function applyEvents(state, contract, events, seed) {
  const next = { ...state, progress: [...state.progress] };
  const newlyDone = [];
  let reward = 0;

  contract.forEach((task, i) => {
    const t = BY_ID[task.templateId];
    if (!t || next.progress[i] >= task.target) return;
    for (const e of events) {
      if (next.progress[i] >= task.target) break;
      if (t.matches(e, task.param, seed)) next.progress[i] += 1;
    }
    if (next.progress[i] >= task.target) {
      newlyDone.push(i);
      reward += task.reward;
    }
  });

  let completedNow = false;
  let bonus = 0;
  if (!next.completed && contract.every((task, i) => next.progress[i] >= task.target)) {
    completedNow = true;
    next.completed = true;
    next.streak = next.lastCompletedDay === prevDay(next.day) ? next.streak + 1 : 1;
    next.bestStreak = Math.max(next.bestStreak, next.streak);
    next.lastCompletedDay = next.day;
    next.totalCompleted += 1;
    bonus = bonusFor(next.streak);
    reward += bonus;
  }

  const changed = next.progress.some((p, i) => p !== state.progress[i]);
  return { state: next, changed, newlyDone, completedNow, reward, bonus };
}

/** The streak as the player should see it: a missed day means it's gone. */
const liveStreak = (state) =>
  state.lastCompletedDay === state.day || state.lastCompletedDay === prevDay(state.day) ? state.streak : 0;

/** Client payload. */
function view(state, contract) {
  const streak = liveStreak(state);
  return {
    day: state.day,
    resetsAt: resetsAt(state.day),
    tasks: contract.map((task, i) => ({
      templateId: task.templateId,
      tier: task.tier,
      title: task.title,
      hint: task.hint,
      target: task.target,
      progress: Math.min(task.target, state.progress[i]),
      done: state.progress[i] >= task.target,
      reward: task.reward,
    })),
    completed: state.completed,
    streak,
    bestStreak: state.bestStreak,
    totalCompleted: state.totalCompleted,
    // What finishing today pays: if the streak is alive (yesterday done), it
    // continues; otherwise today starts a new one at 1.
    bonus: state.completed ? bonusFor(state.streak) : bonusFor(streak + 1),
  };
}

function dailyView(user, userId, now = new Date()) {
  const today = dayKey(now);
  return view(normalize(user?.daily, today), generateContract(String(userId), today));
}

/**
 * Count accepted events toward the user's Daily Survey and persist. Returns
 * { view, reward, newlyDone, completedNow, bonus } - the caller pays `reward`
 * into the universe the events happened in.
 *
 * Concurrency: two discovery posts can land at once. The write is
 * conditional on the revision it read (`daily.rev`), so a racing request
 * can't double-count a task completion; the loser re-reads and re-applies.
 */
async function recordDailyProgress(User, userId, seed, events, now = new Date()) {
  if (!events?.length) return null;
  const today = dayKey(now);
  const contract = generateContract(String(userId), today);

  for (let attempt = 0; attempt < 3; attempt++) {
    const user = await User.findById(userId).select("daily").lean();
    if (!user) return null;
    const state = normalize(user.daily, today);
    const result = applyEvents(state, contract, events, seed);
    const out = {
      view: view(result.state, contract),
      reward: result.reward,
      newlyDone: result.newlyDone,
      completedNow: result.completedNow,
      bonus: result.bonus,
    };
    if (!result.changed) return { ...out, reward: 0, newlyDone: [], completedNow: false, bonus: 0 };

    const rev = user.daily?.rev;
    const filter = rev === undefined || rev === null
      ? { _id: userId, "daily.rev": { $exists: false } }
      : { _id: userId, "daily.rev": rev };
    const write = await User.updateOne(filter, { $set: { daily: { ...result.state, rev: (rev || 0) + 1 } } });
    if (write.modifiedCount === 1) return out;
  }
  return null; // lost every race - skip rather than double-count
}

module.exports = {
  TEMPLATES, TIER_REWARD, COMPLETE_BONUS,
  dayKey, prevDay, resetsAt, streakMult, bonusFor,
  generateContract, normalize, applyEvents, liveStreak, view, dailyView, recordDailyProgress,
};
