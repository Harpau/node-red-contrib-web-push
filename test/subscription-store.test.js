"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { SubscriptionStore, defaultStorePath, describeStoreError } = require("../lib/subscription-store");
const { createSubscription } = require("./helpers/fixtures");

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-store-"));
  return path.join(dir, "web-push", "config.json");
}

const ID = /^[0-9a-f]{16}$/;
const readFile = (filePath) => JSON.parse(fs.readFileSync(filePath, "utf8")).subscriptions;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A clock that returns the given times one after the other. */
const clock = (...times) => () => new Date(times.shift());

test("stores, reloads, replaces and removes subscriptions", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath });
  const first = createSubscription();
  const second = createSubscription();

  assert.equal(await store.upsert(first), "added");
  assert.equal(await store.upsert(first), "updated");
  assert.equal(await store.upsert(second, { replacesEndpoint: first.endpoint }), "updated");

  const reloaded = new SubscriptionStore({ filePath });
  const list = await reloaded.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].endpoint, second.endpoint);
  assert.ok(list[0].createdAt && list[0].updatedAt);

  if (process.platform !== "win32") {
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  }

  assert.equal(await reloaded.remove([second.endpoint, "https://unknown.example/x"]), 1);
  assert.equal(await new SubscriptionStore({ filePath }).count(), 0);
});

test("enforces the subscription limit for new entries only", async () => {
  const store = new SubscriptionStore({ filePath: tempFile(), maxSubscriptions: 1 });
  const first = createSubscription();
  await store.upsert(first);
  await assert.rejects(store.upsert(createSubscription()), /limit/);
  assert.equal(await store.upsert(first), "updated");
});

test("concurrent writes keep every entry", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath });
  await Promise.all(Array.from({ length: 25 }, () => store.upsert(createSubscription())));
  assert.equal(await new SubscriptionStore({ filePath }).count(), 25);
});

test("a refresh or a replacement keeps what the request does not bring", async () => {
  const filePath = tempFile();
  const times = ["2026-01-02T10:00:00.000Z", "2026-01-02T11:00:00.000Z", "2026-01-02T12:00:00.000Z", "2026-01-02T13:00:00.000Z"];
  const store = new SubscriptionStore({ filePath, now: () => new Date(times.shift()) });
  const device = createSubscription();
  const appUrl = "https://nodered.example/push/";

  await store.upsert({ ...device, name: "Tablet", appUrl });
  const { id } = await store.get(device.endpoint);
  assert.match(id, ID);
  // The page refreshes its entry on every visit, without the device name.
  assert.equal(await store.upsert({ ...device, appUrl: "https://nodered.example/push/?source=pwa" }), "updated");
  assert.deepEqual(await store.get(device.endpoint), {
    ...device,
    name: "Tablet",
    appUrl: "https://nodered.example/push/?source=pwa",
    id,
    createdAt: "2026-01-02T10:00:00.000Z",
    updatedAt: "2026-01-02T11:00:00.000Z",
  });

  // The service worker replaces the entry when the browser renews the subscription.
  const renewed = createSubscription();
  assert.equal(await store.upsert(renewed, { replacesEndpoint: device.endpoint }), "updated");
  assert.equal(await store.get(device.endpoint), undefined);
  assert.deepEqual(await store.get(renewed.endpoint), {
    ...renewed,
    name: "Tablet",
    appUrl: "https://nodered.example/push/?source=pwa",
    id,
    createdAt: "2026-01-02T10:00:00.000Z",
    updatedAt: "2026-01-02T12:00:00.000Z",
  });

  // A name that the request brings wins.
  await store.upsert({ ...renewed, name: "Kitchen" });
  assert.equal((await store.get(renewed.endpoint)).name, "Kitchen");
  assert.deepEqual((await new SubscriptionStore({ filePath }).list()).map((entry) => entry.name), ["Kitchen"]);

  // The copy that get() returns is not the stored entry.
  (await store.get(renewed.endpoint)).name = "changed outside";
  assert.equal((await store.get(renewed.endpoint)).name, "Kitchen");
});

test("a file that is no store is set aside and the store starts empty", async () => {
  for (const content of ["{\"version\":1,\"subscriptions\":[{\"endpoint\":\"https://fcm.googl", "", "{}", "[]", "null", "{\"subscriptions\":{}}"]) {
    const filePath = tempFile();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    const warnings = [];
    const store = new SubscriptionStore({
      filePath,
      now: () => new Date("2026-01-02T03:04:05.678Z"),
      warn: (message) => warnings.push(message),
    });

    assert.equal(await store.count(), 0, content);
    const aside = `${filePath}.broken-20260102T030405678Z`;
    assert.equal(fs.readFileSync(aside, "utf8"), content, "the file is kept for a look at it");
    assert.equal(fs.existsSync(filePath), false);
    assert.deepEqual(warnings, [
      "subscription store config.json was not readable as a store and was moved to config.json.broken-20260102T030405678Z; "
      + "the store starts empty and devices have to subscribe again",
    ]);

    // Devices can subscribe again right away, and the file set aside stays as it was.
    assert.equal(await store.upsert(createSubscription()), "added");
    assert.equal(await new SubscriptionStore({ filePath }).count(), 1);
    assert.equal(fs.readFileSync(aside, "utf8"), content);
    assert.equal(warnings.length, 1);
  }
});

test("entries of a store file that are no subscriptions are skipped", async () => {
  const filePath = tempFile();
  const device = createSubscription();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, subscriptions: [null, "text", { keys: {} }, device] }));
  const warnings = [];
  const store = new SubscriptionStore({ filePath, warn: (message) => warnings.push(message) });
  const [{ id, ...entry }, ...others] = await store.list();
  assert.deepEqual(entry, device);
  assert.match(id, ID);
  assert.deepEqual(others, []);
  assert.deepEqual(warnings, []);
  assert.deepEqual(fs.readdirSync(path.dirname(filePath)), ["config.json"]);
});

test("every entry has an id that stays with the device", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath });
  const first = createSubscription();
  const second = createSubscription();
  // What a request could try to bring along is not taken over.
  assert.equal(await store.upsert({ ...first, id: "0123456789abcdef", blocked: true, failures: 7, lastSuccessAt: "x", createdAt: "x" }), "added");
  await store.upsert(second);

  const [a, b] = await store.list();
  assert.match(a.id, ID);
  assert.match(b.id, ID);
  assert.notEqual(a.id, "0123456789abcdef");
  assert.notEqual(a.id, b.id);
  assert.deepEqual(Object.keys(a).sort(), ["createdAt", "endpoint", "id", "keys", "updatedAt"]);
  assert.equal((await store.getById(a.id)).endpoint, first.endpoint);
  assert.equal(await store.getById("ffffffffffffffff"), undefined);
  assert.equal(await store.getById(undefined), undefined);

  // The id survives a refresh, a new subscription of the same device and a restart.
  await store.upsert({ ...first, name: "Tablet" });
  const renewed = createSubscription();
  const outcome = await store.upsertEntry(renewed, { replacesEndpoint: first.endpoint });
  assert.equal(outcome.result, "updated");
  assert.equal(outcome.replaced, true);
  assert.equal(outcome.entry.id, a.id);
  assert.equal(outcome.entry.name, "Tablet");
  assert.equal((await store.upsertEntry(renewed, { replacesEndpoint: "https://fcm.googleapis.com/fcm/send/unknown" })).replaced, false);
  assert.equal((await store.upsertEntry(renewed, { replacesEndpoint: renewed.endpoint })).replaced, false);
  const reloaded = await new SubscriptionStore({ filePath }).list();
  assert.deepEqual(reloaded.map((entry) => entry.id).sort(), [a.id, b.id].sort());
});

test("entries of an older version get their ids when the file is read, and the file follows", async () => {
  const filePath = tempFile();
  const devices = [createSubscription(), createSubscription(), createSubscription(), createSubscription()];
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({
    version: 1,
    subscriptions: [
      { ...devices[0], name: "Phone", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
      { ...devices[1], id: "00000000000000aa" },
      // The same id twice, as after copying an entry by hand, and one that is no id.
      { ...devices[2], id: "00000000000000aa" },
      { ...devices[3], id: "../../x" },
    ],
  }));
  const before = fs.readFileSync(filePath, "utf8");

  const store = new SubscriptionStore({ filePath, statsFlushDelayMs: 20 });
  const list = await store.list();
  assert.equal(list[0].name, "Phone");
  assert.equal(list[1].id, "00000000000000aa");
  for (const entry of list) {
    assert.match(entry.id, ID);
  }
  assert.equal(new Set(list.map((entry) => entry.id)).size, 4);
  // Reading alone does not write; the ids follow a moment later.
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
  await wait(80);
  await store.writeChain;
  assert.deepEqual(readFile(filePath), list);
  assert.deepEqual((await new SubscriptionStore({ filePath }).list()).map((entry) => entry.id), list.map((entry) => entry.id));
});

test("blocks and unblocks devices, and a device cannot lift its block", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath });
  const device = createSubscription();
  const other = createSubscription();
  await store.upsert({ ...device, name: "Guest" });
  await store.upsert(other);
  const { id } = await store.get(device.endpoint);
  assert.deepEqual(await store.counts(), { total: 2, blocked: 0 });

  const [blocked] = await store.setBlocked([id, "ffffffffffffffff"], true);
  assert.equal(blocked.blocked, true);
  assert.deepEqual(await store.counts(), { total: 2, blocked: 1 });
  assert.equal(readFile(filePath)[0].blocked, true);
  assert.equal(readFile(filePath)[1].blocked, undefined);
  // Blocking a blocked device again changes nothing and still names it.
  assert.deepEqual((await store.setBlocked([id], true)).map((entry) => entry.id), [id]);
  assert.deepEqual(await store.setBlocked(["ffffffffffffffff"], true), []);

  // The page of the device refreshes its entry: the block stays, and so does the name.
  assert.equal(await store.upsert({ ...device, name: "Family phone", appUrl: "https://nodered.example/push/" }), "updated");
  let entry = await store.get(device.endpoint);
  assert.equal(entry.blocked, true);
  assert.equal(entry.name, "Guest");
  assert.equal(entry.appUrl, undefined);

  // Unsubscribing does not remove a blocked entry, so subscribing again is no way out.
  const unsubscribed = await store.removeEntries([device.endpoint, other.endpoint], { unlessBlocked: true });
  assert.deepEqual(unsubscribed.map((removed) => removed.endpoint), [other.endpoint]);
  assert.equal(await store.has(device.endpoint), true);
  assert.equal(await store.has(other.endpoint), false);

  // A new subscription of the same device takes the block along.
  const renewed = createSubscription();
  await store.upsert({ ...renewed, name: "Somebody else" }, { replacesEndpoint: device.endpoint });
  entry = await store.get(renewed.endpoint);
  assert.equal(entry.blocked, true);
  assert.equal(entry.id, id);
  assert.equal(entry.name, "Guest");
  assert.equal((await new SubscriptionStore({ filePath }).get(renewed.endpoint)).blocked, true);

  const [unblocked] = await store.setBlocked([id], false);
  assert.equal("blocked" in unblocked, false);
  assert.equal("blocked" in readFile(filePath)[0], false);
  assert.deepEqual(await store.counts(), { total: 1, blocked: 0 });
  // Unblocked, the device can name itself again and unsubscribe.
  await store.upsert({ ...renewed, name: "Family phone" });
  assert.equal((await store.get(renewed.endpoint)).name, "Family phone");
  assert.equal((await store.removeEntries([renewed.endpoint], { unlessBlocked: true })).length, 1);

  // Taking the place of a blocked entry with an entry of one's own is no way out either.
  const turnedAway = createSubscription();
  const second = createSubscription();
  await store.upsert({ ...turnedAway, name: "Turned away" });
  await store.upsert({ ...second, name: "Second" });
  await store.setBlocked([(await store.get(turnedAway.endpoint)).id], true);
  const merged = await store.upsertEntry({ ...second, name: "Renamed" }, { replacesEndpoint: turnedAway.endpoint });
  assert.equal(merged.result, "updated");
  assert.equal(merged.replaced, true);
  assert.equal(merged.entry.blocked, true);
  assert.equal(merged.entry.name, "Second");
  assert.deepEqual(await store.counts(), { total: 1, blocked: 1 });
});

test("removes devices by id and renames them", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath });
  const devices = [createSubscription(), createSubscription(), createSubscription()];
  for (const [index, device] of devices.entries()) {
    await store.upsert({ ...device, name: `Device ${index}` });
  }
  const ids = (await store.list()).map((entry) => entry.id);

  const renamed = await store.rename(ids[0], "Kitchen");
  assert.equal(renamed.name, "Kitchen");
  assert.equal(readFile(filePath)[0].name, "Kitchen");
  // Renaming is no visit of the device.
  assert.equal(renamed.updatedAt, (await store.get(devices[0].endpoint)).updatedAt);
  assert.equal("name" in await store.rename(ids[0], undefined), false);
  assert.equal("name" in readFile(filePath)[0], false);
  assert.equal(await store.rename("ffffffffffffffff", "Nobody"), undefined);

  // A blocked device can be removed by its id.
  await store.setBlocked([ids[1]], true);
  const removed = await store.removeByIds([ids[1], ids[2], "ffffffffffffffff"]);
  assert.deepEqual(removed.map((entry) => entry.name), ["Device 1", "Device 2"]);
  assert.deepEqual(readFile(filePath).map((entry) => entry.id), [ids[0]]);
  assert.deepEqual(await store.removeByIds([ids[1]]), []);
});

test("notes when notifications were accepted or refused", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({
    filePath,
    statsFlushDelayMs: 5000,
    now: clock("2026-01-02T10:00:00.000Z", "2026-01-02T10:00:01.000Z", "2026-01-02T11:00:00.000Z", "2026-01-02T12:00:00.000Z", "2026-01-02T13:00:00.000Z", "2026-01-02T14:00:00.000Z", "2026-01-02T15:00:00.000Z"),
  });
  const good = createSubscription();
  const bad = createSubscription();
  await store.upsert(good);
  await store.upsert(bad);

  await store.recordDeliveries([
    { endpoint: good.endpoint, ok: true },
    { endpoint: bad.endpoint, ok: false, error: "push service answered HTTP 403" },
    { endpoint: "https://fcm.googleapis.com/fcm/send/not-stored", ok: true },
  ]);
  await store.recordDeliveries([{ endpoint: bad.endpoint, ok: false, error: `push service not reachable ${"x".repeat(400)}` }]);

  let [first, second] = await store.list();
  assert.equal(first.lastSuccessAt, "2026-01-02T11:00:00.000Z");
  assert.equal("failures" in first, false);
  assert.equal(second.failures, 2);
  assert.equal(second.lastFailureAt, "2026-01-02T12:00:00.000Z");
  assert.equal(second.lastError.length, 200);
  assert.equal(second.lastSuccessAt, undefined);
  assert.equal((await store.list()).length, 2);

  // A success ends the row of failures.
  await store.recordDeliveries([{ endpoint: bad.endpoint, ok: true }]);
  [, second] = await store.list();
  assert.deepEqual(
    { failures: second.failures, lastFailureAt: second.lastFailureAt, lastError: second.lastError, lastSuccessAt: second.lastSuccessAt },
    { failures: undefined, lastFailureAt: undefined, lastError: undefined, lastSuccessAt: "2026-01-02T13:00:00.000Z" },
  );

  // Failures belong to the subscription they were sent to: its successor
  // starts without them, but keeps the time of the last success.
  await store.recordDeliveries([{ endpoint: bad.endpoint, ok: false, error: "push service answered HTTP 403" }]);
  const renewed = createSubscription();
  await store.upsert(renewed, { replacesEndpoint: bad.endpoint });
  const successor = await store.get(renewed.endpoint);
  assert.equal("failures" in successor, false);
  assert.equal("lastError" in successor, false);
  assert.equal(successor.lastSuccessAt, "2026-01-02T13:00:00.000Z");
});

test("delivery times are written a moment later, and at the latest when the store closes", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath, statsFlushDelayMs: 40 });
  const device = createSubscription();
  await store.upsert(device);

  // Many notifications in a row lead to one write, not to one each.
  let writes = 0;
  const persist = store.persist.bind(store);
  store.persist = () => {
    writes += 1;
    return persist();
  };
  for (let count = 0; count < 5; count += 1) {
    await store.recordDeliveries([{ endpoint: device.endpoint, ok: true }]);
  }
  assert.equal(writes, 0);
  assert.equal(readFile(filePath)[0].lastSuccessAt, undefined);
  await wait(120);
  await store.writeChain;
  assert.equal(writes, 1);
  assert.equal(typeof readFile(filePath)[0].lastSuccessAt, "string");

  // A change that is written at once takes the waiting times along.
  await store.recordDeliveries([{ endpoint: device.endpoint, ok: false, error: "push service answered HTTP 500" }]);
  await store.upsert(createSubscription());
  assert.equal(readFile(filePath)[0].failures, 1);
  assert.equal(writes, 2);
  await wait(120);
  assert.equal(writes, 2, "nothing is left for the timer");

  // Closing writes what waits, and afterwards no write follows on its own.
  await store.recordDeliveries([{ endpoint: device.endpoint, ok: true }]);
  await store.close();
  assert.equal(writes, 3);
  assert.equal("failures" in readFile(filePath)[0], false);
  await store.recordDeliveries([{ endpoint: device.endpoint, ok: false, error: "late" }]);
  await wait(120);
  assert.equal(writes, 3);
  assert.equal("failures" in readFile(filePath)[0], false);
});

test("a later write that fails is reported once, and the store catches up", async () => {
  const filePath = tempFile();
  const warnings = [];
  const store = new SubscriptionStore({ filePath, statsFlushDelayMs: 20, warn: (message) => warnings.push(message) });
  const device = createSubscription();
  await store.upsert(device);
  const folder = path.dirname(filePath);

  // A file in the place of the store folder: nothing can be written below it.
  fs.rmSync(folder, { recursive: true });
  fs.writeFileSync(folder, "in the way");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await store.recordDeliveries([{ endpoint: device.endpoint, ok: true }]);
    await wait(60);
    await store.writeChain.catch(() => undefined);
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^subscription store could not be written: E[A-Z]+: .*mkdir/);
  assert.equal(warnings[0].includes(device.endpoint), false);

  fs.rmSync(folder);
  await store.close();
  assert.equal(typeof readFile(filePath)[0].lastSuccessAt, "string");
  assert.equal(warnings.length, 1);
});

test("tells listeners about changes of the device list", async () => {
  const filePath = tempFile();
  const store = new SubscriptionStore({ filePath });
  let calls = 0;
  const stop = store.onChange(() => { calls += 1; });
  store.onChange(() => { throw new Error("a listener that fails"); });
  const device = createSubscription();

  await store.upsert(device);
  assert.equal(calls, 1);
  const { id } = await store.get(device.endpoint);
  await store.rename(id, "Tablet");
  await store.setBlocked([id], true);
  await store.setBlocked([id], false);
  assert.equal(calls, 4);

  // Nothing changed, so nobody is told.
  await store.rename(id, "Tablet");
  await store.setBlocked([id], false);
  await store.remove(["https://fcm.googleapis.com/fcm/send/unknown"]);
  await store.recordDeliveries([{ endpoint: device.endpoint, ok: true }]);
  assert.equal(calls, 4);

  // A change that could not be written is no news for the status of a node.
  const folder = path.dirname(filePath);
  fs.rmSync(folder, { recursive: true });
  fs.writeFileSync(folder, "in the way");
  await assert.rejects(store.rename(id, "Kitchen"));
  assert.equal(calls, 4);
  fs.rmSync(folder);

  await store.removeByIds([id]);
  assert.equal(calls, 5);
  stop();
  await store.upsert(device);
  assert.equal(calls, 5);
});

test("a read error is not kept: the store works again once its cause is gone", async () => {
  const filePath = tempFile();
  // A folder in the place of the file cannot be read as a file.
  fs.mkdirSync(filePath, { recursive: true });
  const warnings = [];
  const store = new SubscriptionStore({ filePath, warn: (message) => warnings.push(message) });

  for (const attempt of [store.count(), store.list(), store.upsert(createSubscription())]) {
    await assert.rejects(attempt, (error) => {
      assert.equal(error.code, "EISDIR");
      assert.match(describeStoreError(error), /^EISDIR: /);
      return true;
    });
  }
  // Nothing was moved or overwritten, and nothing was reported as repaired.
  assert.equal(fs.statSync(filePath).isDirectory(), true);
  assert.deepEqual(warnings, []);

  fs.rmdirSync(filePath);
  assert.equal(await store.count(), 0);
  assert.equal(await store.upsert(createSubscription()), "added");
  assert.equal(await new SubscriptionStore({ filePath }).count(), 1);
});

test("store errors are described without anything that could be file content", () => {
  const fileError = Object.assign(new Error("EACCES: permission denied, open '/data/web-push/config.json'"), {
    code: "EACCES",
    syscall: "open",
  });
  assert.equal(describeStoreError(fileError), "EACCES: permission denied, open '/data/web-push/config.json'");
  assert.equal(describeStoreError(new SyntaxError('Unexpected token in "endpoint":"https://fcm.googleapis.com/fcm/send/abc"')), "unexpected error (SyntaxError)");
  assert.equal(describeStoreError(new Error("subscription limit reached")), "unexpected error (Error)");
  assert.equal(describeStoreError(undefined), "unexpected error (unknown)");
  assert.equal(describeStoreError("text"), "unexpected error (unknown)");
});

test("the default store path cannot leave the user directory", () => {
  assert.equal(defaultStorePath("/data", "../../etc/x"), path.join("/data", "web-push", ".._.._etc_x.json"));
});
