"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const registerConfigNode = require("../nodes/web-push-config");
const { generateVapidKeys } = require("../lib/push-client");
const { normalizeVapidKey, validateVapidDetails } = require("../lib/vapid");
const { createFakeRed, createFakeResponse } = require("./helpers/fake-red");
const { createVapidKeys } = require("./helpers/fixtures");

test("generated VAPID keys pass validation", async () => {
  const keys = await generateVapidKeys();
  assert.deepEqual(validateVapidDetails({ subject: "mailto:admin@example.invalid", ...keys }), []);
});

test("validation reports problems without repeating the private key", () => {
  const privateKey = "secret-private-key-value";
  const problems = validateVapidDetails({ subject: "https://localhost/x", publicKey: "abc", privateKey });
  assert.equal(problems.length, 3);
  assert.equal(problems.join(" ").includes(privateKey), false);
  assert.match(validateVapidDetails({ subject: "admin@example.invalid" }).join(), /mailto/);
});

test("keys from different pairs are reported, without repeating a key", async () => {
  const first = await generateVapidKeys();
  const second = await generateVapidKeys();
  const subject = "mailto:admin@example.invalid";

  const mixed = validateVapidDetails({ subject, publicKey: first.publicKey, privateKey: second.privateKey });
  assert.deepEqual(mixed, ["public key and private key do not belong together"]);

  // 32 bytes, but no valid private key: zero is outside the allowed range.
  const zero = Buffer.alloc(32).toString("base64url");
  assert.deepEqual(validateVapidDetails({ subject, publicKey: first.publicKey, privateKey: zero }), ["private key is not a valid P-256 key"]);

  // The test fixture must produce real pairs as well, also for short private keys.
  for (let i = 0; i < 300; i += 1) {
    assert.deepEqual(validateVapidDetails({ subject, ...createVapidKeys() }), []);
  }
});

test("a subject that is no URL is reported", () => {
  const keys = createVapidKeys();
  assert.match(validateVapidDetails({ subject: "https://[", ...keys }).join(), /subject must be/);
  assert.deepEqual(validateVapidDetails({ subject: "https://nodered.example/contact", ...keys }), []);
});

test("keys pasted with base64 padding or white space are accepted", async () => {
  const keys = await generateVapidKeys();
  assert.equal(normalizeVapidKey(`  ${keys.publicKey}=\n`), keys.publicKey);
  assert.equal(normalizeVapidKey(undefined), "");

  const { RED, registeredTypes } = createFakeRed({ settings: { userDir: "/tmp/unused" } });
  registerConfigNode(RED);
  const node = new (registeredTypes.get("web-push config"))({
    id: "cfg",
    subject: "mailto:admin@example.invalid",
    publicKey: `${keys.publicKey}=`,
    credentials: { privateKey: ` ${keys.privateKey}= ` },
  });

  assert.deepEqual(node.problems, []);
  // The push library refuses padded keys, so the node hands them on without padding.
  assert.deepEqual(node.getVapidDetails(), { subject: "mailto:admin@example.invalid", ...keys });
});

test("the private key stays a credential and is not a node property", async () => {
  const keys = await generateVapidKeys();
  const { RED, registeredTypes } = createFakeRed({ settings: { userDir: "/tmp/unused" } });
  registerConfigNode(RED);
  const node = new (registeredTypes.get("web-push config"))({
    id: "cfg",
    subject: " mailto:admin@example.invalid ",
    publicKey: keys.publicKey,
    credentials: { privateKey: keys.privateKey },
  });

  assert.deepEqual(node.problems, []);
  assert.equal(node.subject, "mailto:admin@example.invalid");
  assert.equal(node.maxSubscriptions, 20);
  assert.equal(node.allowAnyEndpoint, false);
  assert.equal(node.getVapidDetails().privateKey, keys.privateKey);
  assert.equal(Object.values(node).some((value) => value === keys.privateKey), false);
});

test("the editor endpoint generates a key pair", async () => {
  const { RED } = createFakeRed();
  registerConfigNode(RED, { generateVapidKeys: async () => ({ publicKey: "pub", privateKey: "priv" }) });
  const res = createFakeResponse();
  await RED.httpAdmin.find("POST", "/web-push/vapid-keys")({}, res);
  assert.deepEqual(res.body, { publicKey: "pub", privateKey: "priv" });
});
