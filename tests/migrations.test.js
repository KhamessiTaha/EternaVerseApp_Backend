// tests/migrations.test.js - one-world-v1: every universe from before one
// world at a time is deleted, exactly once per database.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runMigrations } = require("../utils/migrations");

const fakeModels = () => {
  const state = { universes: 3, migrations: [], synced: 0 };
  return {
    state,
    Universe: {
      deleteMany: async () => { state.universes = 0; },
      syncIndexes: async () => { state.synced++; },
    },
    Migration: {
      findOne: async (q) => state.migrations.find((m) => m.name === q.name) ?? null,
      create: async (d) => { state.migrations.push(d); },
    },
  };
};

test("one-world-v1 deletes every universe once, then never again", async () => {
  const m = fakeModels();
  assert.deepEqual(await runMigrations({ ...m, syncIndexes: true }), ["one-world-v1"]);
  assert.equal(m.state.universes, 0);
  assert.equal(m.state.synced, 1);
  m.state.universes = 1; // a universe made after the update
  assert.deepEqual(await runMigrations({ ...m, syncIndexes: true }), []);
  assert.equal(m.state.universes, 1);
});

test("offline, the index is left to the local store", async () => {
  const m = fakeModels();
  await runMigrations({ ...m, syncIndexes: false });
  assert.equal(m.state.synced, 0);
});

test("a racing second run that loses the flag insert is not an error", async () => {
  const m = fakeModels();
  m.Migration.create = async () => { const e = new Error("dup"); e.code = 11000; throw e; };
  assert.deepEqual(await runMigrations({ ...m, syncIndexes: false }), ["one-world-v1"]);
});

// End to end, on the desktop's local store.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ev-migrate-"));
let server;
after(async () => { await server?.close(); });

test("the desktop backend clears old universes on its first start, and only then", async () => {
  console.log = () => {};
  const { LocalStore } = require("../local/localStore");
  const { startLocalServer, LOCAL_KEY_HEADER } = require("../local/server");
  const { ObjectId } = require("mongoose").mongo.BSON;

  const seedStore = new LocalStore(path.join(dataDir, "db"));
  await seedStore.collection("users").insertOne({ _id: new ObjectId(), username: "Someone", email: "x@y.z", password: "x" });
  await seedStore.collection("universes").insertOne({ _id: new ObjectId(), userId: new ObjectId(), name: "Old A" });
  await seedStore.collection("universes").insertOne({ _id: new ObjectId(), userId: new ObjectId(), name: "Old B" });

  const files = () => fs.readdirSync(path.join(dataDir, "db", "universes")).filter((f) => f.endsWith(".json")).length;
  assert.equal(files(), 2);

  server = await startLocalServer({ dataDir });
  assert.equal(files(), 0, "old universes are gone");
  const users = await new LocalStore(path.join(dataDir, "db")).collection("users").find({}).toArray();
  assert.equal(users.length, 1, "accounts are kept");

  const call = async (method, route, token, body) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${route}`, {
      method,
      headers: { "content-type": "application/json", [LOCAL_KEY_HEADER]: server.accessKey, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const { body: auth } = await call("POST", "/api/auth/local");
  const made = await call("POST", "/api/universe", auth.token, { name: "After" });
  assert.equal(made.status, 201);
  await server.close();

  server = await startLocalServer({ dataDir });
  assert.equal(files(), 1, "a universe made after the update survives the next start");
});
