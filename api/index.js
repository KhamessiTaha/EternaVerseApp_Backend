const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const mongoose = require("mongoose");

dotenv.config();

// Set by local/server.js (the desktop build): models are already wired to an
// on-disk store, so there is no MongoDB to connect to and no analytics to send.
const LOCAL_MODE = Boolean(process.env.EV_LOCAL_DB);

let isConnected = false;

async function connectDB() {
  if (isConnected && mongoose.connection.readyState === 1) {
    return;
  }
  
  try {
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    isConnected = true;
    console.log("MongoDB connected");
  } catch (err) {
    console.error("MongoDB error:", err);
    throw err;
  }
}

const app = express();

// Initialize Vercel Analytics
if (!LOCAL_MODE) {
  try {
    require("@vercel/analytics").inject();
  } catch (err) {
    console.warn("Vercel Analytics initialization warning:", err.message);
  }
}

app.use(cors());
app.use(express.json());

if (!LOCAL_MODE) {
  app.use(async (req, res, next) => {
    try {
      await connectDB();
      next();
    } catch (err) {
      res.status(500).json({ error: "Database connection failed" });
    }
  });

  // One-time data migrations (utils/migrations.js), once per instance. A
  // failure clears the memo so the next request tries again. The desktop runs
  // them at start-up instead (local/server.js).
  const { runMigrations } = require("../utils/migrations");
  let migrated = null;
  const ensureMigrated = () => {
    if (!migrated) {
      migrated = runMigrations({
        Universe: require("../models/Universe"),
        Migration: require("../models/Migration"),
      }).catch((err) => { migrated = null; throw err; });
    }
    return migrated;
  };
  app.use(async (req, res, next) => {
    try {
      await ensureMigrated();
      next();
    } catch (err) {
      console.error("Migration error:", err);
      res.status(500).json({ error: "Database migration failed" });
    }
  });
}

app.get("/", (req, res) => {
  res.send("EternaVerseApp API running on Vercel");
});

app.get("/api", (req, res) => {
  res.send("EternaVerseApp API running on Vercel");
});

const authRoutes = require("../routes/auth");
const userRoutes = require("../routes/user");
const universeRoutes = require("../routes/universe");

app.use("/api/auth", authRoutes);
app.use("/api/user", userRoutes);
app.use("/api/universe", universeRoutes);

module.exports = app;