"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  KNOWN_PUSH_SERVICE_HOSTS,
  SubscriptionError,
  endpointHost,
  normalizeSubscription,
  parsePushServices,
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

test("rejects endpoints outside the known push services", () => {
  for (const host of ["127.0.0.1", "localhost", "internal.example", "evilfcm.googleapis.com.example", "notpush.apple.com"]) {
    assert.throws(() => normalizeSubscription(createSubscription(host)), SubscriptionError, host);
  }
  assert.ok(normalizeSubscription(createSubscription("FCM.GOOGLEAPIS.COM")));
  // The switch of versions before 0.8.0 that let any host in is gone.
  assert.throws(() => normalizeSubscription(createSubscription("push.example"), { allowAnyEndpoint: true }), /not a known push service/);
});

test("a named push service is allowed by its exact host and port only", () => {
  const { hosts } = parsePushServices("push.example.com, 10.0.0.5:8443");
  const accepted = (endpointHost) => {
    try {
      normalizeSubscription(createSubscription(endpointHost), { pushServices: hosts });
      return true;
    } catch (error) {
      assert.ok(error instanceof SubscriptionError);
      assert.match(error.message, /not a known push service/);
      return false;
    }
  };

  for (const host of ["push.example.com", "PUSH.example.com", "push.example.com:443", "10.0.0.5:8443", "fcm.googleapis.com"]) {
    assert.equal(accepted(host), true, host);
  }
  // Neither a neighbour nor another service on the same machine.
  for (const host of [
    "example.com", "x.push.example.com", "evilpush.example.com", "push.example.com.evil.example", "push.example.com.",
    "push.example.com:8443", "10.0.0.5", "10.0.0.5:443", "10.0.0.6:8443", "localhost", "127.0.0.1",
  ]) {
    assert.equal(accepted(host), false, host);
  }

  // The page and the log can say which host was refused; the rest of the endpoint stays out of it.
  const strange = createSubscription("push.example.net:8443");
  assert.throws(() => normalizeSubscription(strange, { pushServices: hosts }), (error) => {
    assert.equal(error.unknownHost, "push.example.net:8443");
    assert.equal(error.message.includes("push.example.net"), false);
    return true;
  });
});

test("results and the log name a push service the way the config node expects it", () => {
  for (const [endpoint, host] of [
    ["https://fcm.googleapis.com/fcm/send/abc", "fcm.googleapis.com"],
    ["https://push.example.com:443/up/abc", "push.example.com"],
    ["https://push.example.com:8443/up/abc", "push.example.com:8443"],
    ["https://[fd00::1]:8443/up/abc", "[fd00::1]:8443"],
  ]) {
    assert.equal(endpointHost(endpoint), host);
    assert.deepEqual(parsePushServices(host), { hosts: [host], invalid: [] });
  }
  assert.equal(endpointHost("no address"), "invalid");
});

test("the list of push services takes host names, ports and pasted addresses", () => {
  for (const [text, hosts] of [
    [undefined, []],
    [null, []],
    ["", []],
    [" , ;\n", []],
    ["push.example.com", ["push.example.com"]],
    ["Push.Example.COM", ["push.example.com"]],
    ["push.example.com,push.example.net", ["push.example.com", "push.example.net"]],
    ["push.example.com; push.example.net\n10.0.0.5:8443", ["push.example.com", "push.example.net", "10.0.0.5:8443"]],
    ["push.example.com:443", ["push.example.com"]],
    ["[fd00::1]:8443", ["[fd00::1]:8443"]],
    ["localhost:8443", ["localhost:8443"]],
    ["https://push.example.com/up?x=1#y", ["push.example.com"]],
    ["HTTPS://push.example.com:8443/", ["push.example.com:8443"]],
    // A name with umlauts counts in the form that an endpoint has.
    ["b\u00fccher.example", ["xn--bcher-kva.example"]],
  ]) {
    assert.deepEqual(parsePushServices(text), { hosts, invalid: [] }, String(text));
  }
});

test("an entry that names no host is left out and reported by its position", () => {
  for (const entry of [
    "*", "*.example.com", "http://push.example.com", "https:/push.example.com", "https://", "//push.example.com",
    "user:secret@push.example.com", "https://user:secret@push.example.com/", "push.example.com:", "push.example.com:99999",
    "push..", ":8443", "/up", "[fd00::1", "300.1.1.1",
  ]) {
    assert.deepEqual(parsePushServices(`push.example.net, ${entry}, 10.0.0.5`), { hosts: ["push.example.net", "10.0.0.5"], invalid: [2] }, entry);
  }
});

test("accepts the push service of Chrome Beta, Dev and Canary by its exact name only", () => {
  const subscription = createSubscription("jmt17.google.com");
  assert.equal(normalizeSubscription(subscription).endpoint, subscription.endpoint);
  assert.ok(normalizeSubscription(createSubscription("JMT17.Google.com")));
  assert.deepEqual(KNOWN_PUSH_SERVICE_HOSTS, ["jmt17.google.com"]);

  for (const host of ["x.jmt17.google.com", "jmt18.google.com", "google.com", "www.google.com", "jmt17.google.com.evil.example", "evil-jmt17.google.com"]) {
    assert.throws(() => normalizeSubscription(createSubscription(host)), /not a known push service/, host);
  }
  assert.throws(() => KNOWN_PUSH_SERVICE_HOSTS.push("evil.example"), TypeError);
});

test("rejects non-https endpoints and endpoints with credentials, also for a named push service", () => {
  const subscription = createSubscription();
  const pushServices = ["push.example.com"];
  for (const host of ["fcm.googleapis.com", "push.example.com"]) {
    assert.throws(() => normalizeSubscription({ ...subscription, endpoint: `http://${host}/x` }, { pushServices }), /https/);
    assert.throws(() => normalizeSubscription({ ...subscription, endpoint: `https://u:p@${host}/x` }, { pushServices }), /credentials/);
  }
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
