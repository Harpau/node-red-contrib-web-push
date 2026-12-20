"use strict";

// Uses the real web-push library: the request for a push service must carry
// a VAPID JWT signed with our key and a payload that only the subscribed
// browser can decrypt.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const ece = require("http_ece");

const { buildNotification, buildSendOptions, serializeForSubscription } = require("../lib/notification");
const { generateVapidKeys } = require("../lib/push-client");
const { normalizeSubscription } = require("../lib/subscriptions");
const { createClientKeys } = require("./helpers/fixtures");

test("the push request is VAPID-signed and decrypts to the declarative payload", async () => {
  const webPush = await import("web-push");
  const vapid = await generateVapidKeys();
  const client = createClientKeys();
  const subscription = normalizeSubscription({
    endpoint: "https://web.push.apple.com/QOz1example",
    keys: client.keys,
    appUrl: "https://nodered.example/web-push/",
  });

  const payload = serializeForSubscription(buildNotification("Waschmaschine fertig", { title: "Haus" }), subscription);
  const details = webPush.generateRequestDetails(subscription, payload, {
    ...buildSendOptions({ ttl: 300, urgency: "high", topic: "laundry" }),
    vapidDetails: { subject: "mailto:admin@example.invalid", ...vapid },
  });

  assert.equal(details.method, "POST");
  assert.equal(details.endpoint, subscription.endpoint);
  assert.equal(details.headers.TTL, 300);
  assert.equal(details.headers.Urgency, "high");
  assert.equal(details.headers.Topic, "laundry");
  assert.equal(details.headers["Content-Encoding"], "aes128gcm");

  const [, token, key] = details.headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, vapid.publicKey);
  const [header, claims, signature] = token.split(".");
  const publicKey = crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: Buffer.from(vapid.publicKey, "base64url").subarray(1, 33).toString("base64url"), y: Buffer.from(vapid.publicKey, "base64url").subarray(33).toString("base64url") },
    format: "jwk",
  });
  assert.ok(crypto.verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  const claimSet = JSON.parse(Buffer.from(claims, "base64url"));
  assert.equal(claimSet.aud, "https://web.push.apple.com");
  assert.equal(claimSet.sub, "mailto:admin@example.invalid");

  const decrypted = ece.decrypt(details.body, { version: "aes128gcm", privateKey: client.ecdh, authSecret: client.auth.toString("base64url") });
  assert.deepEqual(JSON.parse(decrypted.toString("utf8")), {
    web_push: 8030,
    notification: { title: "Haus", body: "Waschmaschine fertig", navigate: "https://nodered.example/web-push/" },
  });
});
