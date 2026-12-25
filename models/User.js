const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  // Dev/test privileges. Deliberately NOT settable through any API route -
  // the only way to grant it is editing the document directly in MongoDB.
  isAdmin: { type: Boolean, default: false },
  // Anonymous demo account (POST /auth/guest). Full-featured while active;
  // POST /auth/claim upgrades it in place to a real account (same _id, so the
  // guest's universes are simply kept - no reassignment).
  isGuest: { type: Boolean, default: false },
  // Account-wide achievements, unlocked by evaluating a universe's state
  // (see utils/achievements.js) - persist across all of a player's universes.
  achievements: {
    type: [{ id: { type: String, required: true }, unlockedAt: { type: Date, default: Date.now } }],
    default: [],
  },
  // Every species that has reached the stars under this player, across every
  // universe (see utils/pantheon.js). A legacy is recorded on the universe
  // where it happened, so without this copy the one thing the game calls
  // "immortal" would die with that universe. Same lifetime as achievements.
  pantheon: {
    type: [{
      civId: { type: String, required: true },
      designation: { type: String, default: null },
      ascendedAt: { type: Date, default: Date.now },
      ageGyr: { type: String, default: null },
      uplifts: { type: Number, default: 0 },
      rescues: { type: Number, default: 0 },
      pacifies: { type: Number, default: 0 },
      shepherdedFor: { type: Number, default: 0 },
      // Where they rose - a civId is only unique within its own universe.
      universeId: { type: String, default: null },
      universeName: { type: String, default: null },
    }],
    default: [],
  },
  // The Self: the warden's cross-universe identity (see utils/selfSync.js).
  //
  // This lived only in localStorage under a GLOBAL key, so clearing cookies
  // destroyed a player's entire identity and two accounts on one browser
  // shared one warden. It belongs to the ACCOUNT. localStorage stays as a
  // write-through cache and offline buffer; the server merges rather than
  // overwrites, so two devices can never clobber each other.
  //
  // Mixed because the shape is owned and validated by selfSync.normalize(),
  // which is the single place that decides what a valid Self is.
  self: { type: mongoose.Schema.Types.Mixed, default: null },
  // Everything this player has BUILT, across every universe (utils/artifacts.js).
  // Universes die; works don't. This is the list the Curator names when you
  // arrive somewhere new - the same job the pantheon does for ascended species.
  works: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // Universes that ENDED, newest first, capped (utils/echoes.js). With the
  // pantheon and works, the third thing a run leaves behind: each one can
  // return as an "elegy" echo in a later universe. Recorded the moment a
  // universe ends, so deleting the universe doesn't erase that it existed.
  fallen: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // Account-wide ship loadout (see utils/hullCatalog.js) - cosmetic only,
  // carries across every universe. Validated server-side against the
  // player's unlocked achievements on every write, never trust the client.
  // The Daily Survey (utils/dailySurvey.js): today's progress + the day
  // streak. The contract itself is derived from userId + day, never stored.
  // Mixed because dailySurvey.normalize() owns the shape; `rev` guards
  // concurrent writes.
  daily: { type: mongoose.Schema.Types.Mixed, default: null },
  hull: { type: String, default: "interceptor" },
  shipColor: { type: String, default: "#dfa73f" },
}, { timestamps: true });

const User = mongoose.model("User", userSchema);
module.exports = User;
