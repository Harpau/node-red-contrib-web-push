"use strict";

// Uses the real web-push library. Nothing here reaches a push service: the
// local failures stop before any request, and the network failure is a
// connection to a closed port on this machine.
const assert = require("node:assert/strict");
const net = require("node:net");
const test = require("node:test");

const { LocalSendError, generateVapidKeys, sendPush } = require("../lib/push-client");
const { createSubscription } = require("./helpers/fixtures");

const PAYLOAD = JSON.stringify({ notification: { title: "T" } });

async function options(overrides = {}) {
  const keys = await generateVapidKeys();
  return { vapidDetails: { subject: "mailto:admin@example.invalid", ...keys, ...overrides }, timeout: 2000 };
}

function closedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("a device key that cannot be used for encryption is a local failure", async () => {
  const subscription = createSubscription();
  const bytes = Buffer.from(subscription.keys.p256dh, "base64url");
  bytes[40] ^= 0x01; // no longer a point on the curve
  subscription.keys.p256dh = bytes.toString("base64url");

  await assert.rejects(sendPush(subscription, PAYLOAD, await options()), (error) => {
    assert.ok(error instanceof LocalSendError);
    assert.equal(error.local, true);
    assert.equal(error.message, "push message could not be prepared");
    assert.equal(error.cause.code, "ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY");
    return true;
  });
});

test("VAPID keys the library refuses are a local failure", async () => {
  const keys = await generateVapidKeys();
  const padded = await options({ publicKey: `${keys.publicKey}=`, privateKey: keys.privateKey });

  await assert.rejects(sendPush(createSubscription(), PAYLOAD, padded), (error) => {
    assert.equal(error.local, true);
    assert.match(error.cause.message, /URL safe Base 64/);
    return true;
  });
});

test("a push service that cannot be reached is not a local failure", async () => {
  const subscription = { ...createSubscription(), endpoint: `https://127.0.0.1:${await closedPort()}/push/abc` };

  await assert.rejects(sendPush(subscription, PAYLOAD, await options()), (error) => {
    assert.equal(error.local, undefined);
    // Normally ECONNREFUSED; the point is that the network reported it.
    assert.match(error.code, /^E[A-Z]+$/);
    return true;
  });
});

test("a library that cannot be loaded is a local failure", async () => {
  const loadWebPush = async () => { throw new Error("Cannot find package 'web-push'"); };

  await assert.rejects(sendPush(createSubscription(), PAYLOAD, await options(), { loadWebPush }), (error) => {
    assert.equal(error.local, true);
    assert.equal(error.message, "web-push library could not be loaded");
    assert.match(error.cause.message, /Cannot find package/);
    return true;
  });
});
