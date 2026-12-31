// utils/migrations.js
//
// One-time data migrations, each run exactly once per database and recorded
// in the `migrations` collection (models/Migration.js).
//
//   one-world-v1 - one universe at a time (utils/oneWorld.js). Accounts held
//                  any number of universes before; every one of them is
//                  deleted, once. Accounts, the Warden's memory (pantheon,
//                  works, fallen), achievements and the seed boards are kept.
//                  The owner approved deleting them all: no real players yet.
//
// Atlas runs this from the request gate in api/index.js (memoized per
// serverless instance); the desktop runs it at start-up in local/server.js.

const MIGRATIONS = [
  {
    name: "one-world-v1",
    async run({ Universe, syncIndexes }) {
      await Universe.deleteMany({});
      // The unique userId index can only be built once the duplicates are
      // gone. The local store enforces it from the schema instead.
      if (syncIndexes) await Universe.syncIndexes();
    },
  },
];

/** Run every migration this database hasn't seen. Returns the names it ran. */
async function runMigrations({ Universe, Migration, syncIndexes = true }) {
  const ran = [];
  for (const m of MIGRATIONS) {
    if (await Migration.findOne({ name: m.name })) continue;
    await m.run({ Universe, syncIndexes });
    try {
      await Migration.create({ name: m.name });
    } catch (err) {
      // Another instance recorded it first; the work is idempotent.
      if (err?.code !== 11000) throw err;
    }
    ran.push(m.name);
  }
  return ran;
}

module.exports = { runMigrations, MIGRATIONS };