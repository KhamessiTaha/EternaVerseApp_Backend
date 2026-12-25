"use strict";

// A file-backed stand-in for the slice of the MongoDB driver's Collection API
// that Mongoose actually calls. It is what lets the desktop build play with no
// database server at all: Mongoose still owns schemas, defaults, casting,
// validation, hooks, timestamps and change tracking, and only the final
// "send this to the server" step lands here instead of on Atlas.
//
// Storage: one EJSON file per document, <dataDir>/<collection>/<id>.json.
// EJSON (not JSON) so Dates and ObjectIds come back as Dates and ObjectIds -
// lean reads hand the raw stored value straight to route code. Every write is
// a whole-file tmp+rename, so a crash mid-save leaves the previous version
// intact rather than half a universe.
//
// Deliberately NOT a general database: it implements the operators the
// backend uses (and their obvious neighbours), and throws on anything else so
// a new query shape fails loudly in tests instead of silently matching wrong.

const fs = require("fs");
const path = require("path");
const { EJSON, ObjectId } = require("mongoose").mongo.BSON;

// ---------------------------------------------------------------- values

const isObjectId = (v) => v != null && typeof v === "object" && v._bsontype === "ObjectId";
const isPlainObject = (v) => v != null && typeof v === "object" && !Array.isArray(v)
  && !(v instanceof Date) && !isObjectId(v) && !Buffer.isBuffer(v);

function clone(v) {
  if (v === null || typeof v !== "object") return v;
  if (v instanceof Date) return new Date(v.getTime());
  if (isObjectId(v)) return new ObjectId(v.toHexString());
  if (Buffer.isBuffer(v)) return Buffer.from(v);
  if (Array.isArray(v)) return v.map(clone);
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, clone(x)]));
  const out = {};
  for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = clone(v[k]);
  return out;
}

const canonical = (v) => EJSON.stringify(v === undefined ? null : v, { relaxed: false });

function equal(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  // Mongoose casts query values to the schema's types, but be lenient across
  // ObjectId/string the way route code tends to compare them.
  if (isObjectId(a) || isObjectId(b)) return String(a) === String(b);
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (typeof a !== "object" || typeof b !== "object") return false;
  return canonical(a) === canonical(b);
}

// Mongo's cross-type sort order, reduced to the types this game stores.
function typeRank(v) {
  if (v == null) return 0;
  if (typeof v === "number") return 1;
  if (typeof v === "string") return 2;
  if (isPlainObject(v)) return 3;
  if (Array.isArray(v)) return 4;
  if (isObjectId(v)) return 5;
  if (typeof v === "boolean") return 6;
  if (v instanceof Date) return 7;
  return 8;
}

function compare(a, b) {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (a == null) return 0;
  if (a instanceof Date) return a.getTime() - b.getTime();
  if (isObjectId(a)) return a.toHexString() < b.toHexString() ? -1 : a.toHexString() > b.toHexString() ? 1 : 0;
  if (typeof a === "object") {
    const ca = canonical(a);
    const cb = canonical(b);
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------- paths

// Every value a dotted path reaches, descending through arrays the way Mongo
// does ("legacies.civId" reaches each legacy's civId).
function reach(value, parts) {
  if (parts.length === 0) return [value];
  if (value == null || typeof value !== "object") return [];
  const [head, ...rest] = parts;
  if (Array.isArray(value)) {
    if (/^\d+$/.test(head)) return reach(value[Number(head)], rest);
    return value.flatMap((el) => (el != null && typeof el === "object" ? reach(el, parts) : []));
  }
  if (!(head in value)) return [];
  return reach(value[head], rest);
}

function getPath(obj, dotted) {
  let cur = obj;
  for (const part of dotted.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function checkPart(part, dotted) {
  if (part === "" || part.startsWith("$")) {
    throw new Error(`localStore: unsupported update path "${dotted}"`);
  }
  if (part === "__proto__" || part === "constructor" || part === "prototype") {
    throw new Error(`localStore: refusing update path "${dotted}"`);
  }
}

function setPath(obj, dotted, value) {
  const parts = dotted.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    checkPart(part, dotted);
    const key = Array.isArray(cur) ? Number(part) : part;
    if (cur[key] == null || typeof cur[key] !== "object") {
      cur[key] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    }
    cur = cur[key];
  }
  const last = parts[parts.length - 1];
  checkPart(last, dotted);
  if (Array.isArray(cur)) {
    const idx = Number(last);
    while (cur.length < idx) cur.push(null);
    cur[idx] = value;
  } else {
    cur[last] = value;
  }
}

function unsetPath(obj, dotted) {
  const parts = dotted.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    checkPart(parts[i], dotted);
    cur = cur?.[parts[i]];
    if (cur == null || typeof cur !== "object") return;
  }
  const last = parts[parts.length - 1];
  checkPart(last, dotted);
  if (Array.isArray(cur)) {
    if (/^\d+$/.test(last) && Number(last) < cur.length) cur[Number(last)] = null; // Mongo semantics
  } else {
    delete cur[last];
  }
}

// ---------------------------------------------------------------- filters

const isOperatorObject = (v) => isPlainObject(v) && Object.keys(v).length > 0
  && Object.keys(v).every((k) => k.startsWith("$"));

function matchCondition(found, values, cond) {
  if (cond instanceof RegExp) return values.some((v) => typeof v === "string" && cond.test(v));
  if (!isOperatorObject(cond)) {
    if (cond == null) return !found || values.some((v) => v == null);
    return values.some((v) => equal(v, cond));
  }
  for (const [op, arg] of Object.entries(cond)) {
    switch (op) {
      case "$eq":
        if (!matchCondition(found, values, arg)) return false;
        break;
      case "$ne":
        if (matchCondition(found, values, arg)) return false;
        break;
      case "$in":
        if (!arg.some((x) => matchCondition(found, values, x))) return false;
        break;
      case "$nin":
        if (arg.some((x) => matchCondition(found, values, x))) return false;
        break;
      case "$exists":
        if (Boolean(arg) !== found) return false;
        break;
      case "$gt": case "$gte": case "$lt": case "$lte": {
        const ok = values.some((v) => {
          if (v == null || typeRank(v) !== typeRank(arg)) return false;
          const c = compare(v, arg);
          return op === "$gt" ? c > 0 : op === "$gte" ? c >= 0 : op === "$lt" ? c < 0 : c <= 0;
        });
        if (!ok) return false;
        break;
      }
      case "$size":
        if (!values.some((v) => Array.isArray(v) && v.length === arg)) return false;
        break;
      case "$not":
        if (matchCondition(found, values, arg)) return false;
        break;
      case "$elemMatch":
        if (!values.some((v) => Array.isArray(v) && v.some((el) => (
          isOperatorObject(arg) ? matchCondition(true, [el], arg) : matches(el, arg)
        )))) return false;
        break;
      default:
        throw new Error(`localStore: unsupported query operator ${op}`);
    }
  }
  return true;
}

function matches(doc, filter) {
  if (filter == null) return true;
  for (const [key, cond] of Object.entries(filter)) {
    if (key === "$and") {
      if (!cond.every((f) => matches(doc, f))) return false;
    } else if (key === "$or") {
      if (!cond.some((f) => matches(doc, f))) return false;
    } else if (key === "$nor") {
      if (cond.some((f) => matches(doc, f))) return false;
    } else if (key.startsWith("$")) {
      throw new Error(`localStore: unsupported query operator ${key}`);
    } else {
      const hits = reach(doc, key.split("."));
      // An array field matches on the array itself OR any of its elements.
      const values = hits.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
      if (!matchCondition(hits.length > 0, values, cond)) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- projection

function project(doc, projection) {
  if (!projection || Object.keys(projection).length === 0) return doc;
  const entries = Object.entries(projection);
  for (const [, v] of entries) {
    if (v !== 0 && v !== 1 && v !== true && v !== false) {
      throw new Error("localStore: only inclusion/exclusion projections are supported");
    }
  }
  const fields = entries.filter(([k]) => k !== "_id");
  const keepId = projection._id === undefined ? true : Boolean(projection._id);

  if (fields.length === 0) {
    const out = { ...doc };
    if (!keepId) delete out._id;
    return out;
  }
  if (fields[0][1]) { // inclusion: Mongo rejects mixed include/exclude
    const out = {};
    if (keepId && doc._id !== undefined) out._id = doc._id;
    for (const [k] of fields) {
      const v = getPath(doc, k);
      if (v !== undefined) setPath(out, k, v);
    }
    return out;
  }
  const out = clone(doc);
  for (const [k] of fields) unsetPath(out, k);
  if (!keepId) delete out._id;
  return out;
}

// ---------------------------------------------------------------- sort

function sortSpec(sort) {
  if (!sort) return [];
  if (sort instanceof Map) return [...sort];
  if (Array.isArray(sort)) return Array.isArray(sort[0]) ? sort : [sort];
  if (typeof sort === "string") return [[sort, 1]];
  return Object.entries(sort);
}

function sortDocs(docs, sort) {
  const spec = sortSpec(sort).map(([k, dir]) => [k, dir === -1 || dir === "desc" || dir === "descending" ? -1 : 1]);
  if (spec.length === 0) return docs;
  return docs.sort((a, b) => {
    for (const [k, dir] of spec) {
      const c = compare(getPath(a, k), getPath(b, k));
      if (c !== 0) return c * dir;
    }
    return 0;
  });
}

// ---------------------------------------------------------------- updates

function applyUpdate(doc, update) {
  const ops = Object.keys(update);
  if (ops.length === 0) return;
  if (!ops.every((k) => k.startsWith("$"))) {
    throw new Error("localStore: update must use operators ($set, $inc, ...)");
  }
  for (const [op, fields] of Object.entries(update)) {
    if (fields == null) continue;
    for (const [p, raw] of Object.entries(fields)) {
      const value = clone(raw);
      switch (op) {
        case "$set":
          setPath(doc, p, value);
          break;
        case "$unset":
          unsetPath(doc, p);
          break;
        case "$setOnInsert":
          break; // only meaningful for upserts, which are refused below
        case "$inc": {
          const cur = getPath(doc, p);
          setPath(doc, p, (typeof cur === "number" ? cur : 0) + value);
          break;
        }
        case "$min": case "$max": {
          const cur = getPath(doc, p);
          const c = cur === undefined ? null : compare(value, cur);
          if (c === null || (op === "$min" ? c < 0 : c > 0)) setPath(doc, p, value);
          break;
        }
        case "$currentDate":
          setPath(doc, p, new Date());
          break;
        case "$push": case "$addToSet": {
          let arr = getPath(doc, p);
          if (arr === undefined || arr === null) { arr = []; setPath(doc, p, arr); }
          if (!Array.isArray(arr)) throw new Error(`localStore: ${op} on non-array "${p}"`);
          const each = isPlainObject(value) && "$each" in value ? value.$each : [value];
          for (const item of each) {
            if (op === "$addToSet" && arr.some((x) => equal(x, item))) continue;
            if (op === "$push" && isPlainObject(value) && typeof value.$position === "number") {
              arr.splice(value.$position + each.indexOf(item), 0, item);
            } else {
              arr.push(item);
            }
          }
          if (op === "$push" && isPlainObject(value) && typeof value.$slice === "number") {
            const kept = value.$slice >= 0 ? arr.slice(0, value.$slice) : arr.slice(value.$slice);
            arr.splice(0, arr.length, ...kept);
          }
          break;
        }
        case "$pullAll": case "$pull": {
          const arr = getPath(doc, p);
          if (!Array.isArray(arr)) break;
          const drop = (el) => {
            if (op === "$pullAll") return value.some((x) => equal(el, x));
            if (isOperatorObject(value)) return matchCondition(true, [el], value);
            if (isPlainObject(value) && isPlainObject(el)) return matches(el, value);
            return equal(el, value);
          };
          const kept = arr.filter((el) => !drop(el));
          arr.splice(0, arr.length, ...kept);
          break;
        }
        default:
          throw new Error(`localStore: unsupported update operator ${op}`);
      }
    }
  }
}

// ---------------------------------------------------------------- disk

const ID_SAFE = /^[A-Za-z0-9_-]{1,128}$/;
const fileName = (id) => {
  const s = String(id);
  return `${ID_SAFE.test(s) ? s : encodeURIComponent(s).replace(/\./g, "%2E")}.json`;
};

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// rename-over-existing can briefly fail on Windows while an antivirus or the
// indexer holds the old file open; a short retry rides that out.
function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 8 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      sleepSync(15 * (attempt + 1));
    }
  }
}

function duplicateKeyError(collection, fields, doc) {
  const keyValue = Object.fromEntries(fields.map((f) => [f, getPath(doc, f) ?? null]));
  const indexName = fields.map((f) => `${f}_1`).join("_");
  const err = new Error(
    `E11000 duplicate key error collection: ${collection} index: ${indexName} dup key: ${JSON.stringify(keyValue)}`,
  );
  err.name = "MongoServerError";
  err.code = 11000;
  err.keyPattern = Object.fromEntries(fields.map((f) => [f, 1]));
  err.keyValue = keyValue;
  return err;
}

// ---------------------------------------------------------------- collection

class LocalCollection {
  constructor(dir, name, uniqueIndexes = []) {
    this.name = name;
    this.dir = path.join(dir, name);
    this.unique = [["_id"], ...uniqueIndexes];
    this.docs = null; // id string -> stored document (never handed out)
  }

  _load() {
    if (this.docs) return;
    this.docs = new Map();
    fs.mkdirSync(this.dir, { recursive: true });
    for (const entry of fs.readdirSync(this.dir)) {
      const file = path.join(this.dir, entry);
      if (entry.endsWith(".tmp")) {
        // Left by a crash before its rename: the .json beside it is intact.
        try { fs.unlinkSync(file); } catch { /* best effort */ }
        continue;
      }
      if (!entry.endsWith(".json")) continue;
      try {
        const doc = EJSON.parse(fs.readFileSync(file, "utf8"), { relaxed: true });
        this.docs.set(String(doc._id), doc);
      } catch (err) {
        // Never delete a save we can't read - set it aside for recovery.
        console.error(`localStore: unreadable ${file}: ${err.message}`);
        try { renameWithRetry(file, `${file}.corrupt-${Date.now()}`); } catch { /* leave it */ }
      }
    }
  }

  _write(doc) {
    const file = path.join(this.dir, fileName(doc._id));
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, EJSON.stringify(doc, { relaxed: true }));
    renameWithRetry(tmp, file);
  }

  _delete(id) {
    try {
      fs.unlinkSync(path.join(this.dir, fileName(id)));
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }

  _checkUnique(candidate, ignoreId) {
    for (const fields of this.unique) {
      const key = fields.map((f) => getPath(candidate, f) ?? null);
      for (const [id, other] of this.docs) {
        if (id === ignoreId) continue;
        if (fields.every((f, i) => equal(getPath(other, f) ?? null, key[i]))) {
          throw duplicateKeyError(this.name, fields, candidate);
        }
      }
    }
  }

  _select(filter) {
    this._load();
    // Fast path for the overwhelmingly common lookup by _id.
    if (filter && Object.keys(filter).length === 1 && filter._id != null && !isOperatorObject(filter._id)) {
      const doc = this.docs.get(String(filter._id));
      return doc && matches(doc, filter) ? [doc] : [];
    }
    return [...this.docs.values()].filter((doc) => matches(doc, filter));
  }

  _read(filter, options = {}) {
    let docs = this._select(filter);
    if (options.sort) docs = sortDocs([...docs], options.sort);
    if (options.skip) docs = docs.slice(options.skip);
    if (options.limit) docs = docs.slice(0, Math.abs(options.limit));
    return docs.map((doc) => clone(project(doc, options.projection)));
  }

  async insertOne(doc) {
    this._load();
    const stored = clone(doc);
    if (stored._id === undefined) stored._id = new ObjectId();
    this._checkUnique(stored, null);
    this._write(stored);
    this.docs.set(String(stored._id), stored);
    return { acknowledged: true, insertedId: stored._id };
  }

  async insertMany(docs) {
    const insertedIds = {};
    for (let i = 0; i < docs.length; i++) insertedIds[i] = (await this.insertOne(docs[i])).insertedId;
    return { acknowledged: true, insertedCount: docs.length, insertedIds };
  }

  async findOne(filter, options = {}) {
    return this._read(filter, { ...options, limit: 1 })[0] ?? null;
  }

  find(filter, options = {}) {
    const run = () => this._read(filter, options);
    return {
      toArray: async () => run(),
      explain: async () => ({ localStore: true }),
      [Symbol.asyncIterator]: async function* iterate() { yield* run(); },
    };
  }

  async countDocuments(filter) {
    return this._select(filter).length;
  }

  async estimatedDocumentCount() {
    this._load();
    return this.docs.size;
  }

  _update(filter, update, options, many) {
    if (options && options.upsert) throw new Error("localStore: upsert is not supported");
    const targets = this._select(filter);
    const chosen = many ? targets : targets.slice(0, 1);
    let modifiedCount = 0;
    // Stage every change first so a unique-key clash leaves nothing half-done.
    const staged = chosen.map((doc) => {
      const next = clone(doc);
      applyUpdate(next, update);
      if (next._id !== undefined && !equal(next._id, doc._id)) {
        throw new Error("localStore: _id is immutable");
      }
      return [doc, next];
    });
    for (const [doc, next] of staged) this._checkUnique(next, String(doc._id));
    for (const [doc, next] of staged) {
      if (canonical(doc) === canonical(next)) continue;
      this._write(next);
      this.docs.set(String(next._id), next);
      modifiedCount++;
    }
    return {
      acknowledged: true,
      matchedCount: chosen.length,
      modifiedCount,
      upsertedCount: 0,
      upsertedId: null,
    };
  }

  async updateOne(filter, update, options) {
    return this._update(filter, update, options, false);
  }

  async updateMany(filter, update, options) {
    return this._update(filter, update, options, true);
  }

  _remove(filter, many) {
    const targets = this._select(filter);
    const chosen = many ? targets : targets.slice(0, 1);
    for (const doc of chosen) {
      this._delete(doc._id);
      this.docs.delete(String(doc._id));
    }
    return { acknowledged: true, deletedCount: chosen.length };
  }

  async deleteOne(filter) {
    return this._remove(filter, false);
  }

  async deleteMany(filter) {
    return this._remove(filter, true);
  }
}

class LocalStore {
  constructor(dir) {
    if (!dir) throw new Error("localStore: a data directory is required");
    this.dir = dir;
    this.collections = new Map();
    fs.mkdirSync(dir, { recursive: true });
  }

  collection(name, uniqueIndexes) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || name.includes("..")) {
      throw new Error(`localStore: bad collection name ${name}`);
    }
    if (!this.collections.has(name)) {
      this.collections.set(name, new LocalCollection(this.dir, name, uniqueIndexes));
    }
    return this.collections.get(name);
  }
}

module.exports = {
  LocalStore,
  LocalCollection,
  // exported for tests
  _internals: { matches, project, applyUpdate, sortDocs, equal, clone },
};
