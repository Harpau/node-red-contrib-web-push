"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { SubscriptionError, isAllowedEndpointHost, normalizeSubscription } = require("../lib/subscriptions");
const { createSubscription } = require("./helpers/fixtures");

test("accepts subscriptions of the known browser push services", () => {
  for (const host of ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns2-am3p.notify.windows.com"]) {
    const subscription = createSubscription(host);
    const normalized = normalizeSubscription(subscription);
    assert.equal(normalized.endpoint, subscription.endpoint);
    assert.deepEqual(normalized.keys, subscription.keys);
  }
});

test("rejects endpoints outside the known push services unless allowed", () => {
  for (const host of ["127.0.0.1", "localhost", "internal.example", "evilfcm.googleapis.com.example", "notpush.apple.com"]) {
    assert.throws(() => normalizeSubscription(createSubscription(host)), SubscriptionError, host);
  }
  assert.ok(normalizeSubscription(createSubscription("push.example"), { allowAnyEndpoint: true }));
  assert.equal(isAllowedEndpointHost("FCM.GOOGLEAPIS.COM"), true);
});

test("rejects non-https endpoints and endpoints with credentials, also when any endpoint is allowed", () => {
  const subscription = createSubscription();
  assert.throws(() => normalizeSubscription({ ...subscription, endpoint: "http://fcm.googleapis.com/x" }, { allowAnyEndpoint: true }), /https/);
  assert.throws(() => normalizeSubscription({ ...subscription, endpoint: "https://u:p@fcm.googleapis.com/x" }, { allowAnyEndpoint: true }), /credentials/);
  assert.throws(() => normalizeSubscription({ ...subscription, endpoint: "not a url" }), /valid URL/);
  assert.throws(() => normalizeSubscription({ ...subscription, endpoint: `https://fcm.googleapis.com/${"x".repeat(2100)}` }), /too long/);
});

test("rejects malformed keys", () => {
  const subscription = createSubscription();
  assert.throws(() => normalizeSubscription({ endpoint: subscription.endpoint }), /keys are missing/);
  assert.throws(() => normalizeSubscription({ ...subscription, keys: { ...subscription.keys, p256dh: "abc" } }), /p256dh/);
  assert.throws(() => normalizeSubscription({ ...subscription, keys: { ...subscription.keys, auth: "!!" } }), /auth/);
  assert.throws(() => normalizeSubscription(null), /object/);
  assert.throws(() => normalizeSubscription([subscription]), /object/);
});

test("keeps only known keys and cleans name and app URL", () => {
  const subscription = createSubscription();
  const normalized = normalizeSubscription({
    ...subscription,
    expirationTime: null,
    extra: "dropped",
    name: "  Haralds\u0007 iPhone  ",
    appUrl: "https://nodered.example/web-push/#top",
  });
  assert.deepEqual(Object.keys(normalized).sort(), ["appUrl", "endpoint", "keys", "name"]);
  assert.equal(normalized.name, "Haralds iPhone");
  assert.equal(normalized.appUrl, "https://nodered.example/web-push/");
  assert.throws(() => normalizeSubscription({ ...subscription, appUrl: "javascript:alert(1)" }), /http or https/);
  assert.throws(() => normalizeSubscription({ ...subscription, name: 42 }), /name/);
});
