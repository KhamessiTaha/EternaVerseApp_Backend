const mongoose = require("mongoose");

// One row per one-time data migration that has run on this database
// (utils/migrations.js). The unique name is what makes a migration run once
// even when two serverless instances start together.
const migrationSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  ranAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model("Migration", migrationSchema);