"use strict";

// The desktop build's backend: the same Express app the website talks to,
// running inside the Electron main process on loopback, with its models
// writing to files under the player's profile instead of to Atlas.
//
//   const server = await startLocalServer({ dataDir });
//   // forward requests to http://127.0.0.1:${server.port}
//   // with header `${LOCAL_KEY_HEADER}: ${server.accessKey}`
//
// One player, one machine, so there is one local profile and no passwords:
// POST /api/auth/local returns its token (creating it on first launch).
//
// Loopback is not private - any web page in the player's browser can fetch
// 127.0.0.1. Every request must therefore carry `accessKey`, a fresh random
// value per launch that only the desktop shell (which proxies the game's
// requests and adds it) ever sees.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const LOCAL_KEY_HEADER = "x-eternaverse-local-key";
const LOCAL_EMAIL = "warden@local.eternaverse";
const LOCAL_USERNAME = "Warden";
const TOKEN_LIFETIME = "3650d"; // there is nothing to expire a session *for*

function readOrCreateSecret(file) {
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64,}$/.test(existing)) return existing;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const secret = crypto.randomBytes(48).toString("hex");
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

function sameKey(given, expected) {
  if (typeof given !== "string" || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function startLocalServer({ dataDir, host = "127.0.0.1", port = 0, accessKey } = {}) {
  if (!dataDir) throw new Error("startLocalServer: dataDir is required");
  fs.mkdirSync(dataDir, { recursive: true });

  // Persisted, so tokens survive restarts; per-install, so no two players'
  // saves share a signing key.
  process.env.JWT_SECRET = readOrCreateSecret(path.join(dataDir, "secret.key"));
  process.env.EV_LOCAL_DB = "1";

  const express = require("express");
  const bcrypt = require("bcryptjs");
  const jwt = require("jsonwebtoken");
  const User = require("../models/User");
  const Universe = require("../models/Universe");
  const Run = require("../models/Run");
  const Migration = require("../models/Migration");
  const { useLocalStorage } = require("./mongooseLocal");
  const { runMigrations } = require("../utils/migrations");

  useLocalStorage(path.join(dataDir, "db"), [User, Universe, Run, Migration]);
  // One-time data migrations run before the first request is served. The
  // local store has no index API: it enforces the schema's unique fields itself.
  await runMigrations({ Universe, Migration, syncIndexes: false });
  const api = require("../api/index.js");

  const key = accessKey || crypto.randomBytes(32).toString("hex");
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    if (!sameKey(req.get(LOCAL_KEY_HEADER), key)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    return next();
  });

  app.post("/api/auth/local", async (req, res) => {
    try {
      let user = await User.findOne({ email: LOCAL_EMAIL });
      if (!user) {
        user = new User({
          username: LOCAL_USERNAME,
          email: LOCAL_EMAIL,
          // Never used to sign in - the field is required, so it gets an
          // unguessable value rather than an empty one.
          password: await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 10),
        });
        await user.save();
      }
      const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: TOKEN_LIFETIME });
      return res.json({
        token,
        userId: user._id,
        username: user.username,
        isAdmin: false,
        isGuest: false,
        isLocal: true,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.use(api);

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.once("error", reject);
  });

  return {
    port: server.address().port,
    host,
    accessKey: key,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}

module.exports = { startLocalServer, LOCAL_KEY_HEADER, LOCAL_EMAIL };
