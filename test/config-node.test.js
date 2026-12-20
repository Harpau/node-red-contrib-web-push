"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const registerConfigNode = require("../nodes/web-push-config");
const { generateVapidKeys } = require("../lib/push-client");
const { validateVapidDetails } = require("../lib/vapid");
const { createFakeRed, createFakeResponse } = require("./helpers/fake-red");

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
  assert.equal(node.maxSubscriptions, 1000);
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
