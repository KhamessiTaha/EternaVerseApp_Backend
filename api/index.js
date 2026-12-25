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
const cronRoutes = require("../routes/cron");

app.use("/api/auth", authRoutes);
app.use("/api/user", userRoutes);
app.use("/api/universe", universeRoutes);
// Scheduler-facing (CRON_SECRET auth, not JWT) - see routes/cron.js
app.use("/api/cron", cronRoutes);

module.exports = app;