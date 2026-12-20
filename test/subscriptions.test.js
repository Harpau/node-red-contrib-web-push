"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  KNOWN_PUSH_SERVICE_HOSTS,
  SubscriptionError,
  isAllowedEndpointHost,
  normalizeSubscription,
} = require("../lib/subscriptions");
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

test("accepts the push service of Chrome Beta, Dev and Canary by its exact name only", () => {
  const subscription = createSubscription("jmt17.google.com");
  assert.equal(normalizeSubscription(subscription).endpoint, subscription.endpoint);
  assert.equal(isAllowedEndpointHost("JMT17.Google.com"), true);
  assert.deepEqual(KNOWN_PUSH_SERVICE_HOSTS, ["jmt17.google.com"]);

  for (const host of ["x.jmt17.google.com", "jmt18.google.com", "google.com", "www.google.com", "jmt17.google.com.evil.example", "evil-jmt17.google.com"]) {
    assert.throws(() => normalizeSubscription(createSubscription(host)), /not a known push service/, host);
  }
  assert.throws(() => KNOWN_PUSH_SERVICE_HOSTS.push("evil.example"), TypeError);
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

test("rejects a device key that is no point on the curve", () => {
  const subscription = createSubscription();
  const withKey = (bytes) => ({ ...subscription, keys: { ...subscription.keys, p256dh: bytes.toString("base64url") } });
  const valid = Buffer.from(subscription.keys.p256dh, "base64url");

  // Right length and right first byte, but no message can be encrypted for these.
  const origin = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]);
  const outOfRange = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 0xff)]);
  const offByOne = Buffer.from(valid);
  offByOne[64] ^= 1;
  for (const bytes of [origin, outOfRange, offByOne]) {
    assert.throws(() => normalizeSubscription(withKey(bytes)), /subscription key p256dh is invalid/);
  }
  // The compressed form of a valid key is a point, but not in the form Web Push uses.
  const compressed = Buffer.concat([Buffer.from([2 + (valid[64] & 1)]), valid.subarray(1, 33)]);
  assert.throws(() => normalizeSubscription(withKey(compressed)), /subscription key p256dh is invalid/);
  assert.ok(normalizeSubscription(withKey(valid)));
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
