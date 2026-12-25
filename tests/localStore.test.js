// tests/localStore.test.js
//
// The desktop build keeps a player's only copy of their saves in this store,
// so the properties that matter are: what goes in comes back with its types,
// a reopened store sees exactly what was written, and nothing silently
// matches or updates the wrong document.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Types } = require("mongoose");
const { LocalStore, _internals } = require("../local/localStore");

const { matches, project, applyUpdate, sortDocs } = _internals;
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "ev-store-"));

test("documents survive a reopen with Dates and ObjectIds intact", async () => {
  const dir = tmpDir();
  const id = new Types.ObjectId();
  const owner = new Types.ObjectId();
  const when = new Date("2026-12-25T10:00:00.000Z");

  await new LocalStore(dir).collection("universes").insertOne({
    _id: id, userId: owner, createdAt: when, stats: { age: 1.2e9, list: [1, 2] }, big: 2 ** 40,
  });

  const again = await new LocalStore(dir).collection("universes").findOne({ _id: id });
  assert.ok(again.createdAt instanceof Date);
  assert.equal(again.createdAt.getTime(), when.getTime());
  assert.equal(again.userId._bsontype, "ObjectId");
  assert.equal(String(again.userId), String(owner));
  assert.deepEqual(again.stats, { age: 1.2e9, list: [1, 2] });
  assert.equal(again.big, 2 ** 40);
});

test("returned documents are copies - mutating them never touches the store", async () => {
  const col = new LocalStore(tmpDir()).collection("users");
  const { insertedId } = await col.insertOne({ name: "a", tags: ["x"] });
  const doc = await col.findOne({ _id: insertedId });
  doc.tags.push("y");
  doc.name = "b";
  assert.deepEqual(await col.findOne({ _id: insertedId }), { _id: insertedId, name: "a", tags: ["x"] });
});

test("unique fields reject duplicates on insert and update with code 11000", async () => {
  const col = new LocalStore(tmpDir()).collection("users", [["email"]]);
  await col.insertOne({ email: "a@x" });
  const { insertedId } = await col.insertOne({ email: "b@x" });

  await assert.rejects(col.insertOne({ email: "a@x" }), (err) => err.code === 11000);
  await assert.rejects(
    col.updateOne({ _id: insertedId }, { $set: { email: "a@x" } }),
    (err) => err.code === 11000,
  );
  assert.equal((await col.findOne({ _id: insertedId })).email, "b@x", "failed update left no trace");
});

test("filters: equality across ObjectId/string, dotted paths, $exists, $ne, $in, $or, $and, arrays", () => {
  const oid = new Types.ObjectId();
  const doc = { _id: oid, status: "running", daily: { rev: 3 }, tags: ["a", "b"], legacies: [{ civId: "c1" }] };

  assert.ok(matches(doc, { _id: String(oid) }));
  assert.ok(matches(doc, { "daily.rev": 3 }));
  assert.ok(!matches(doc, { "daily.rev": { $exists: false } }));
  assert.ok(matches({ daily: null }, { "daily.rev": { $exists: false } }));
  assert.ok(matches(doc, { status: { $ne: "ended" } }));
  assert.ok(matches(doc, { status: { $in: ["paused", "running"] } }));
  assert.ok(matches(doc, { tags: "b" }), "array contains");
  assert.ok(matches(doc, { "legacies.civId": "c1" }), "path through an array");
  assert.ok(matches(doc, { $or: [{ status: "ended" }, { tags: "a" }] }));
  assert.ok(!matches(doc, { $and: [{ _id: { $ne: oid } }, { status: "running" }] }));
  assert.ok(matches(doc, { missing: null }), "null matches an absent field");
  assert.throws(() => matches(doc, { status: { $where: "1" } }), /unsupported/);
});

test("projection: inclusion keeps _id, exclusion drops only what's named", () => {
  const doc = { _id: 1, name: "n", anomalies: [1], civilizations: [2], nested: { a: 1, b: 2 } };
  assert.deepEqual(project(doc, { name: 1 }), { _id: 1, name: "n" });
  assert.deepEqual(project(doc, { name: 1, _id: 0 }), { name: "n" });
  assert.deepEqual(project(doc, { anomalies: 0, civilizations: 0 }), { _id: 1, name: "n", nested: { a: 1, b: 2 } });
  assert.deepEqual(project(doc, { "nested.a": 1 }), { _id: 1, nested: { a: 1 } });
});

test("updates: $set (dotted + array index), $unset, $inc, $push $each, $addToSet, $pullAll", () => {
  const doc = { a: { b: 1 }, list: [{ v: 1 }, { v: 2 }], n: 1, tags: ["x"], gone: true };
  applyUpdate(doc, {
    $set: { "a.c": 2, "list.1.v": 9 },
    $unset: { gone: 1 },
    $inc: { n: 2, fresh: 5 },
    $push: { tags: { $each: ["y", "z"] } },
  });
  applyUpdate(doc, { $addToSet: { tags: { $each: ["x", "w"] } } });
  applyUpdate(doc, { $pullAll: { tags: ["y"] } });
  assert.deepEqual(doc, {
    a: { b: 1, c: 2 }, list: [{ v: 1 }, { v: 9 }], n: 3, fresh: 5, tags: ["x", "z", "w"],
  });
  assert.throws(() => applyUpdate(doc, { plain: 1 }), /operators/);
  assert.throws(() => applyUpdate(doc, { $set: { "__proto__.x": 1 } }), /refusing/);
  assert.throws(() => applyUpdate(doc, { $rename: { a: "b" } }), /unsupported/);
});

test("updateOne reports matched vs modified, so optimistic-concurrency guards work", async () => {
  const col = new LocalStore(tmpDir()).collection("users");
  const { insertedId } = await col.insertOne({ daily: null });

  const first = await col.updateOne({ _id: insertedId, "daily.rev": { $exists: false } }, { $set: { daily: { rev: 1 } } });
  assert.equal(first.modifiedCount, 1);
  // A second writer still holding the old revision must lose.
  const stale = await col.updateOne({ _id: insertedId, "daily.rev": { $exists: false } }, { $set: { daily: { rev: 1 } } });
  assert.equal(stale.matchedCount, 0);
  const noop = await col.updateOne({ _id: insertedId }, { $set: { daily: { rev: 1 } } });
  assert.deepEqual([noop.matchedCount, noop.modifiedCount], [1, 0]);
});

test("sort is multi-key and stable with limit, like the seed leaderboard query", async () => {
  const col = new LocalStore(tmpDir()).collection("runs");
  const rows = [
    { k: "a", ascensions: 1, rescued: 5, endedAt: new Date(3) },
    { k: "b", ascensions: 2, rescued: 0, endedAt: new Date(2) },
    { k: "c", ascensions: 1, rescued: 5, endedAt: new Date(1) },
    { k: "d", ascensions: 0, rescued: 9, endedAt: new Date(0) },
  ];
  for (const r of rows) await col.insertOne({ shareCode: "S", ...r });
  await col.insertOne({ shareCode: "OTHER", ascensions: 9 });

  const top = await col.find({ shareCode: "S" }, { sort: { ascensions: -1, rescued: -1, endedAt: 1 }, limit: 3 }).toArray();
  assert.deepEqual(top.map((r) => r.k), ["b", "c", "a"]);
  assert.deepEqual(sortDocs([{ x: null }, { x: 2 }, {}], { x: 1 }).map((d) => d.x ?? null), [null, null, 2]);
});

test("deleteOne removes the file, and an unreadable save is set aside, never deleted", async () => {
  const dir = tmpDir();
  const col = new LocalStore(dir).collection("universes");
  const { insertedId } = await col.insertOne({ name: "doomed" });
  await col.deleteOne({ _id: insertedId });
  assert.equal(fs.readdirSync(path.join(dir, "universes")).length, 0);

  fs.writeFileSync(path.join(dir, "universes", "broken.json"), "{ not json");
  const reopened = new LocalStore(dir).collection("universes");
  const origError = console.error;
  console.error = () => {};
  try {
    assert.equal(await reopened.countDocuments({}), 0);
  } finally {
    console.error = origError;
  }
  const left = fs.readdirSync(path.join(dir, "universes"));
  assert.equal(left.length, 1);
  assert.match(left[0], /^broken\.json\.corrupt-\d+$/);
});
