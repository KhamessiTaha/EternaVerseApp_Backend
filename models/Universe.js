const mongoose = require("mongoose");

const Schema = mongoose.Schema;

const AnomalySchema = new Schema({
  id: { type: String, required: true, index: true },
  type: { type: String, required: true, index: true },
  category: { type: String, enum: ["gravitational", "cosmological", "stellar", "quantum", "structural", "electromagnetic"], index: true },
  severity: { type: Number, default: 1, min: 1, max: 5 },
  // The severity it spawned with, set on its first escalation: seals pay on it.
  baseSeverity: { type: Number, min: 1, max: 5 },
  timestamp: { type: Date, default: Date.now, index: true },
  resolved: { type: Boolean, default: false, index: true },
  resolvedAt: { type: Date, default: null },
  effectsRaw: { type: Schema.Types.Mixed, default: {} },
  location: {
    x: { type: Number, default: 0 },
    y: { type: Number, default: 0 },
    z: { type: Number, default: 0 }
  },
  radius: { type: Number, default: 0 },
  description: { type: String },
  decayRate: { type: Number, default: 0 },
  // Steps this anomaly has spent unresolved - drives escalation/spread
  stepsUnresolved: { type: Number, default: 0, min: 0 },
  // Where it came from: "flare" (the simulation) or "surge" (utils/surges.js).
  // Surge tears carry their surge, when they expire, when reserve tears
  // reveal, and whether this one is still a hidden reserve tear.
  origin: { type: String },
  surgeId: { type: String },
  expiresAt: { type: Date },
  revealAt: { type: Date },
  reserve: { type: Boolean, default: false }
}, { _id: false });

const DiscoverySchema = new Schema({
  id: { type: String, required: true, index: true },
  name: { type: String },
  // Must cover EVERY category utils/discoveryValidator.js can emit -
  // tests/discoverySchema.test.js enforces it. `star`/`planet` were missing
  // for months: the validator accepted them, save() threw, and deep-scale
  // scans never persisted. `wonder` is The Hunt (utils/wonders.js).
  category: { type: String, enum: ["galaxy", "nebula", "phenomenon", "anomaly", "star", "planet", "wonder", "echo"], required: true },
  objectClass: { type: String, required: true },
  rarity: { type: String, enum: ["common", "uncommon", "rare", "exceptional", "legendary"], default: "common" },
  researchValue: { type: Number, default: 0, min: 0 },
  location: {
    x: { type: Number, default: 0 },
    y: { type: Number, default: 0 }
  },
  discoveredAt: { type: Date, default: Date.now }
}, { _id: false });

const ResearchSchema = new Schema({
  points: { type: Number, default: 0, min: 0 },
  totalEarned: { type: Number, default: 0, min: 0 },
  discoveryCount: { type: Number, default: 0, min: 0 },
  classesDiscovered: { type: [String], default: [] }
}, { _id: false });

// Generated objectives. Progress is measured as a delta over `baseline`
// (the metric's value when the mission was issued) - see utils/missionSystem.js.
const MissionSchema = new Schema({
  id: { type: String, required: true },
  templateId: { type: String },
  title: { type: String },
  description: { type: String },
  metric: { type: String },
  baseline: { type: Number, default: 0 },
  target: { type: Number, default: 1 },
  reward: { type: Number, default: 0 },
  status: { type: String, enum: ["active", "claimed"], default: "active" },
  issuedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null }
}, { _id: false });

// Ship upgrade levels (0 = stock). Track names and max levels must match
// utils/upgradeCatalog.js, which owns cost/validation.
const UpgradesSchema = new Schema({
  thrusters: { type: Number, default: 0, min: 0, max: 3 },
  boostReactor: { type: Number, default: 0, min: 0, max: 3 },
  scanner: { type: Number, default: 0, min: 0, max: 3 },
  containment: { type: Number, default: 0, min: 0, max: 3 }
}, { _id: false });

const CivilisationSchema = new Schema({
  id: { type: String, required: true },
  type: { type: String, enum: ["Type0", "Type1", "Type2", "Type3"], default: "Type0" },
  createdAt: { type: Date, default: Date.now },
  age: { type: Number, default: 0 },
  developmentLevel: { type: Number, default: 0, min: 0, max: 1 },
  technology: { type: Number, default: 0, min: 0, max: 100 },
  stability: { type: Number, default: 0.5, min: 0, max: 1 },
  population: { type: Number, default: 0, min: 0 },
  resourceDepletion: { type: Number, default: 0, min: 0, max: 1 },
  warlikeness: { type: Number, default: 0, min: 0, max: 1 },
  extinct: { type: Boolean, default: false },
  extinctionDate: { type: Date, default: null },
  extinctionAge: { type: Number, default: null },
  // First Contact: world position (null for civs spawned before locations
  // existed - those simply never appear as beacons) + per-civ contact state
  location: {
    x: { type: Number, default: null },
    y: { type: Number, default: null }
  },
  observed: { type: Boolean, default: false },
  uplifts: { type: Number, default: 0, min: 0 },
  pacifies: { type: Number, default: 0, min: 0 },
  rescues: { type: Number, default: 0, min: 0 },
  // How this civ feels about the player (-1 hostile .. +1 devoted), shifted
  // by contact actions and events; drives attitude (worship/hostile/...)
  relationship: { type: Number, default: 0, min: -1, max: 1 },
  // A chosen species that reached Type III ascends: it becomes a permanent
  // benefactor (the "shepherd's dividend") and frees the player to champion
  // another. The legacy itself is recorded on universe.legacies.
  ascended: { type: Boolean, default: false },
  // Disposition assigned from innate stats; flavors the petitions it raises
  // (militant / devout / scholarly / mercantile / insular).
  personality: { type: String, default: null },
  // Active petition the civ has raised to the player (null when none). Mixed
  // so the option/outcome shape can evolve without a migration.
  petition: { type: Schema.Types.Mixed, default: null },
  // Life Comet (utils/seedLife.js): a people the player seeded is pinned to
  // the world the comet struck - { path: [galaxyId, starId], planetId,
  // planetName } - and remembers it: { at, planetClass, people }. Both null
  // for natural civilizations.
  home: { type: Schema.Types.Mixed, default: null },
  seeded: { type: Schema.Types.Mixed, default: null }
}, { _id: false });

const SignificantEventSchema = new Schema({
  timestamp: { type: Date, default: Date.now },
  age: { type: Number, required: true },
  ageGyr: { type: String },
  type: { type: String, required: true },
  description: { type: String },
  effects: { type: Schema.Types.Mixed }
}, { _id: false });

const MilestonesSchema = new Schema({
  firstGalaxy: { type: Boolean, default: false },
  firstStar: { type: Boolean, default: false },
  firstLife: { type: Boolean, default: false },
  firstCivilization: { type: Boolean, default: false },
  stellarPopulationI: { type: Boolean, default: false },
  complexLifeEra: { type: Boolean, default: false },
  technologicalSingularity: { type: Boolean, default: false },
  greatFilter: { type: Boolean, default: false },
  transcendence: { type: Boolean, default: false }
}, { _id: false });

const ConstantsSchema = new Schema({
  H0_km_s_Mpc: { type: Number, default: 67.4 },
  speedOfLight: { type: Number, default: 2.99792458e8 },
  gravitationalConstant: { type: Number, default: 6.6743e-11 },
  darkMatterDensity: { type: Number, default: 0.26 },
  darkEnergyDensity: { type: Number, default: 0.69 },
  matterDensity: { type: Number, default: 0.05 },
  observableGalaxies: { type: Number, default: 2e11 },
  averageStarsPerGalaxy: { type: Number, default: 1e10 },
  planckTemperature: { type: Number, default: 1.417e32 }
}, { _id: false });

const CurrentStateSchema = new Schema({
  age: { type: Number, default: 0, min: 0 },
  _scaleFactor: { type: Number, default: 1.0, min: 0 },
  expansionRate: { type: Number, default: 67.4 },
  temperature: { type: Number, default: 2.725, min: 0 },
  entropy: { type: Number, default: 0, min: 0 },
  stabilityIndex: { type: Number, default: 1.0, min: 0, max: 1 },
  galaxyCount: { type: Number, default: 0, min: 0 },
  starCount: { type: Number, default: 0, min: 0 },
  blackHoleCount: { type: Number, default: 0, min: 0 },
  habitableSystemsCount: { type: Number, default: 0, min: 0 },
  lifeBearingPlanetsCount: { type: Number, default: 0, min: 0 },
  civilizationCount: { type: Number, default: 0, min: 0 },
  civilizationsCreated: { type: Number, default: 0, min: 0 },
  civilizationsExtinct: { type: Number, default: 0, min: 0 },
  metallicity: { type: Number, default: 0, min: 0, max: 1 },
  cosmicPhase: { 
    type: String, 
    enum: ["dark_ages", "reionization", "galaxy_formation", "stellar_peak", "gradual_decline", "twilight_era", "degenerate_era"],
    default: "dark_ages" 
  },
  stellarGenerations: { type: Number, default: 0, min: 0 },
  energyBudget: { type: Number, default: 1.0, min: 0, max: 1 },
  // Persistent reservoir model (see utils/stabilityConfig.js): consecutive
  // steps spent below the critical threshold (arms collapse), and the
  // health-derived ceiling the reservoir regenerates toward.
  criticalSteps: { type: Number, default: 0, min: 0 },
  stabilityCeiling: { type: Number, default: 1, min: 0, max: 1 }
}, { _id: false });

const MetricsSchema = new Schema({
  playerInterventions: { type: Number, default: 0 },
  deaths: { type: Number, default: 0 },
  anomalyResolutionRate: { type: Number, default: 0 },
  anomaliesResolved: { type: Number, default: 0 },
  warsBrokered: { type: Number, default: 0 },
  // Civilizations the culler DELETED, banked before they stopped existing.
  // universe.civilizations keeps only the 100 most recent extinct, so the
  // chronicle's met/lost/saved counts would otherwise shrink as a universe
  // aged. See physicsEngine._bankCulledCivs and utils/chronicle.js.
  civilizationsMetCulled: { type: Number, default: 0 },
  civilizationsLostCulled: { type: Number, default: 0 },
  civilizationsRescuedCulled: { type: Number, default: 0 },
  // Life Comet seedings, ever (capped at 3 - a seeded people that dies still
  // used its slot). See utils/seedLife.js.
  worldsSeeded: { type: Number, default: 0, min: 0 },
  stabilityScore: { type: Number, default: 1.0 },
  stabilityTrend: { type: Number, default: 0 },
  complexityIndex: { type: Number, default: 0 },
  lifePotentialIndex: { type: Number, default: 0 },
  cosmicHealth: { type: Number, default: 1.0 }
}, { _id: false });

// A completed Chosen-Species arc: the immortal record of a people the player
// shepherded from first fire to Type III. Accumulates across a universe's life
// so championing is repeatable and cumulative, not a one-shot ending.
const LegacySchema = new Schema({
  civId: { type: String, required: true },
  designation: { type: String },
  ascendedAt: { type: Date, default: Date.now },
  ageGyr: { type: String },
  uplifts: { type: Number, default: 0 },
  rescues: { type: Number, default: 0 },
  pacifies: { type: Number, default: 0 },
  shepherdedFor: { type: Number, default: 0 } // civ age at ascension (years)
}, { _id: false });

const UniverseSchema = new Schema({
  // One universe per account (utils/oneWorld.js): running, or ended and
  // waiting to be erased. The unique index is what makes two racing creates
  // yield one universe; the local store enforces it too (mongooseLocal).
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    unique: true
  },
  name: { type: String, required: true, trim: true, index: true },
  seed: { 
    type: String, 
    default: () => Math.random().toString(36).slice(2),
    index: true,
    unique: false 
  },
  difficulty: { 
    type: String, 
    enum: ["Beginner", "Intermediate", "Advanced"], 
    default: "Beginner",
    index: true
  },
  constants: { type: ConstantsSchema, default: () => ({}) },
  initialConditions: {
    initialTemperature: { type: Number, default: 2.725 }
  },
  currentState: { type: CurrentStateSchema, default: () => ({}) },
  lastPlayerPosition: {
    x: { type: Number, default: 0 },
    y: { type: Number, default: 0 }
  },
  // Travel is the clock (utils/travelClock.js): the server's mileage anchor -
  // { odometer, accounted, position: {x, y}, reportedAt, epoch }. Null until
  // the first travel report.
  travel: { type: Schema.Types.Mixed, default: null },
  anomalies: { type: [AnomalySchema], default: [] },
  discoveries: { type: [DiscoverySchema], default: [] },
  research: { type: ResearchSchema, default: () => ({}) },
  upgrades: { type: UpgradesSchema, default: () => ({}) },
  missions: { type: [MissionSchema], default: [] },
  // Sealed field anomalies (and First Light): derived from the seed, never
  // stored, so this is their dedup history - "f:cx:cy:i" ids, FIFO-capped in
  // utils/resolveAnomaly.js.
  sealedField: { type: [String], default: [] },
  // When the last surge opened (utils/surges.js enforces the gap).
  lastSurgeAt: { type: Date, default: null },
  // Per-kind cooldown timestamps for live cosmic event rewards
  // (utils/eventRewards.js) - { supernova: ms, comet: ms, derelict: ms }
  eventRewards: { type: Schema.Types.Mixed, default: {} },
  // Interstellar wars in progress (utils/warSystem.js):
  // [{ id, a: civId, b: civId, scoreA, scoreB, startedAt }]
  activeWars: { type: [Schema.Types.Mixed], default: [] },
  // Monotonic simulation-step counter, persisted so time-bounded mechanics
  // (civ petition deadlines) survive across separate advance calls.
  simStep: { type: Number, default: 0 },
  // The player's "chosen species" - the civ they've committed to shepherding up
  // the Kardashev ladder. Their rise/fall drives the game's long arc.
  chosenCivId: { type: String, default: null },
  // When the scripted first siege was staged (utils/openingSiege.js). Null
  // means it hasn't happened yet; it only ever happens once per universe.
  scriptedSiegeAt: { type: Date, default: null },
  // Harvested matter, per material id (utils/materials.js). Deliberately on
  // the UNIVERSE and not the account: materials are forged by THIS cosmos and
  // die with it. Nothing here outlives the universe.
  materials: { type: Schema.Types.Mixed, default: () => ({}) },
  // The only things the player MAKES (utils/artifacts.js). Beacons, monuments
  // and seed vaults, placed at a position AND a cosmic scale. Copied to the
  // account on placement so a work outlives the cosmos that held it.
  artifacts: { type: [Schema.Types.Mixed], default: [] },
  // What this universe WAS, frozen at the moment it ended (utils/chronicle.js).
  // Taken at the end rather than derived later, because the arrays it
  // summarises get culled as the simulation runs - a late summary would
  // describe only what survived the culling. Null until the universe ends.
  chronicle: { type: Schema.Types.Mixed, default: null },
  // Legacy echoes (utils/echoes.js): sites left in THIS universe by the
  // player's earlier ones - an ascended species, a work, a universe that
  // ended. Snapshotted from the account once (at creation, or first load for
  // older universes) because they depend on account state the client can't be
  // trusted to report; discovery claims are verified against this list.
  echoes: { type: [Schema.Types.Mixed], default: [] },
  echoesSeeded: { type: Boolean, default: false },
  // Build-identity doctrine (utils/doctrineCatalog.js); null = stock, no bias.
  doctrine: { type: String, default: null },
  legacies: { type: [LegacySchema], default: [] },
  civilizations: { type: [CivilisationSchema], default: [] },
  significantEvents: { type: [SignificantEventSchema], default: [] },
  milestones: { type: MilestonesSchema, default: () => ({}) },
  metrics: { type: MetricsSchema, default: () => ({}) },

  status: { 
    type: String, 
    enum: ["running", "paused", "ended"], 
    default: "running",
    index: true
  },
  endCondition: { type: String, default: null },
  endReason: { type: String, default: null },

  createdAt: { type: Date, default: Date.now, index: true },
  lastModified: { type: Date, default: Date.now, index: true },
  lastSimulatedAt: { type: Date, default: Date.now }
}, {
  timestamps: false, // We handle timestamps manually
  minimize: false // Don't remove empty objects
});

// Compound indexes for common queries
UniverseSchema.index({ status: 1, lastModified: -1 });
UniverseSchema.index({ difficulty: 1, status: 1 });

// Virtual for age in Gyr (convenient for queries)
UniverseSchema.virtual('ageGyr').get(function() {
  return this.currentState?.age ? (this.currentState.age / 1e9).toFixed(3) : '0.000';
});

// Virtual for active anomaly count
UniverseSchema.virtual('activeAnomalyCount').get(function() {
  return this.anomalies?.filter(a => !a.resolved).length || 0;
});

// Pre-save hook to update lastModified
UniverseSchema.pre('save', function(next) {
  this.lastModified = new Date();
  next();
});

// Method to get summary (without large arrays)
UniverseSchema.methods.getSummary = function() {
  return {
    _id: this._id,
    name: this.name,
    seed: this.seed,
    difficulty: this.difficulty,
    status: this.status,
    endCondition: this.endCondition,
    endReason: this.endReason,
    currentState: this.currentState,
    metrics: this.metrics,
    milestones: this.milestones,
    activeAnomalies: this.anomalies?.filter(a => !a.resolved).length || 0,
    totalAnomalies: this.anomalies?.length || 0,
    civilizationCount: this.civilizations?.length || 0,
    advancedCivilizations: this.civilizations?.filter(c => c.type !== "Type0").length || 0,
    createdAt: this.createdAt,
    lastModified: this.lastModified,
    ageGyr: this.ageGyr
  };
};

// Static method to cleanup old resolved anomalies across all universes
UniverseSchema.statics.cleanupAllResolvedAnomalies = async function(keepRecentMinutes = 60) {
  const cutoffTime = new Date(Date.now() - keepRecentMinutes * 60 * 1000);
  
  const universes = await this.find({ status: 'running' });
  let totalCleaned = 0;
  
  for (const uni of universes) {
    const before = uni.anomalies.length;
    
    uni.anomalies = uni.anomalies.filter(a => 
      !a.resolved || 
      !a.resolvedAt || 
      new Date(a.resolvedAt) > cutoffTime
    );
    
    const removed = before - uni.anomalies.length;
    
    if (removed > 0) {
      uni.markModified('anomalies');
      await uni.save();
      totalCleaned += removed;
    }
  }
  
  return totalCleaned;
};

module.exports = mongoose.model("Universe", UniverseSchema);