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
  // The page refreshes its entry on every visit, without the device name.
  assert.equal(await store.upsert({ ...device, appUrl: "https://nodered.example/push/?source=pwa" }), "updated");
  assert.deepEqual(await store.get(device.endpoint), {
    ...device,
    name: "Tablet",
    appUrl: "https://nodered.example/push/?source=pwa",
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
  assert.deepEqual(await store.list(), [device]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(fs.readdirSync(path.dirname(filePath)), ["config.json"]);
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
