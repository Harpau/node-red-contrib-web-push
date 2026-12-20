"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { SubscriptionStore, defaultStorePath } = require("../lib/subscription-store");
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

test("the default store path cannot leave the user directory", () => {
  assert.equal(defaultStorePath("/data", "../../etc/x"), path.join("/data", "web-push", ".._.._etc_x.json"));
});
