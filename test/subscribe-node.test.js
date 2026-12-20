"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const registerConfigNode = require("../nodes/web-push-config");
const registerSubscribeNode = require("../nodes/web-push-subscribe");
const { createFakeRed, createFakeResponse, createStreamRequest } = require("./helpers/fake-red");
const { createSubscription, createVapidKeys } = require("./helpers/fixtures");

function setup({ subscribeConfig = {}, configOverrides = {}, maxSubscriptions } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-user-"));
  const nodes = {};
  const { RED, registeredTypes } = createFakeRed({ nodes, settings: { userDir } });
  registerConfigNode(RED);
  registerSubscribeNode(RED);

  const keys = createVapidKeys();
  const ConfigNode = registeredTypes.get("web-push config");
  nodes["cfg-1"] = new ConfigNode({
    id: "cfg-1",
    subject: "mailto:admin@example.invalid",
    publicKey: keys.publicKey,
    maxSubscriptions,
    credentials: { privateKey: keys.privateKey },
    ...configOverrides,
  });

  const SubscribeNode = registeredTypes.get("web-push subscribe");
  const node = new SubscribeNode({ id: "sub-1", config: "cfg-1", path: "/push", title: "Haus <Alarm>", language: "de", ...subscribeConfig });
  return { RED, node, configNode: nodes["cfg-1"], keys, userDir };
}

async function call(handler, req) {
  const res = createFakeResponse();
  await handler(req, res);
  return res;
}

test("serves the web app with the public key and escaped title", async () => {
  const { RED, keys } = setup();
  const index = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/root/push/" });
  assert.match(index.headers["Content-Type"], /text\/html/);
  assert.match(index.headers["Content-Security-Policy"], /default-src 'self'/);
  assert.match(index.body, /<title>Haus &lt;Alarm&gt;<\/title>/);
  assert.ok(index.body.includes(keys.publicKey));
  assert.match(index.body, /Benachrichtigungen aktivieren/);
  assert.equal(index.body.includes(keys.privateKey), false);

  const sw = await call(RED.httpNode.find("GET", "/push/sw.js"), {});
  assert.match(sw.headers["Content-Type"], /javascript/);
  assert.ok(sw.body.includes(keys.publicKey));
  assert.doesNotThrow(() => new Function(sw.body));

  const manifest = JSON.parse((await call(RED.httpNode.find("GET", "/push/manifest.webmanifest"), {})).body);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");

  const redirect = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/root/push?x=1" });
  assert.equal(redirect.redirectedTo, "/root/push/");
});

test("stores a subscription posted by the app and emits an event", async () => {
  const { RED, node, configNode, userDir } = setup();
  const subscription = createSubscription("web.push.apple.com");
  const body = JSON.stringify({ subscription: { ...subscription, expirationTime: null }, name: "iPhone", appUrl: "https://nodered.example/push/" });

  const res = await call(RED.httpNode.find("POST", "/push/subscribe"), createStreamRequest(body));
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(node.sent[0].topic, "subscribed");
  assert.deepEqual(node.sent[0].payload, { name: "iPhone", endpointHost: "web.push.apple.com" });

  const stored = await configNode.store.list();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].appUrl, "https://nodered.example/push/");
  assert.ok(fs.existsSync(path.join(userDir, "web-push", "cfg-1.json")));

  const again = await call(RED.httpNode.find("POST", "/push/subscribe"), { body: JSON.parse(body) });
  assert.equal(again.statusCode, 200);
  assert.equal(node.sent[1].topic, "updated");

  const removed = await call(RED.httpNode.find("POST", "/push/unsubscribe"), { body: { endpoint: subscription.endpoint } });
  assert.equal(removed.statusCode, 200);
  assert.equal(node.sent[2].topic, "unsubscribed");
  assert.equal(await configNode.store.count(), 0);
});

test("rejects invalid, oversized and unknown-host subscriptions", async () => {
  const { RED, configNode } = setup({ maxSubscriptions: "1" });
  const subscribe = RED.httpNode.find("POST", "/push/subscribe");

  assert.equal((await call(subscribe, createStreamRequest("{not json"))).statusCode, 400);
  assert.equal((await call(subscribe, createStreamRequest("x".repeat(9000)))).statusCode, 413);
  const internal = await call(subscribe, { body: { subscription: createSubscription("10.0.0.1") } });
  assert.equal(internal.statusCode, 400);
  assert.equal(internal.body.error, "subscription endpoint is not a known push service");

  assert.equal((await call(subscribe, { body: { subscription: createSubscription() } })).statusCode, 201);
  const full = await call(subscribe, { body: { subscription: createSubscription() } });
  assert.equal(full.statusCode, 507);
  assert.equal(await configNode.store.count(), 1);
});

test("removes its routes on close", async () => {
  const { RED, node } = setup();
  assert.equal(RED.httpNode._router.stack.length, 7);
  await new Promise((resolve) => node.handlers.get("close")(resolve));
  assert.equal(RED.httpNode._router.stack.length, 0);
});

test("does not serve anything with an invalid config or path", () => {
  const invalidKey = setup({ configOverrides: { publicKey: "short" } });
  assert.equal(invalidKey.RED.httpNode._router.stack.length, 0);
  assert.deepEqual(invalidKey.node.statusCalls[0], { fill: "red", shape: "ring", text: "invalid config" });
  assert.equal(JSON.stringify(invalidKey.node.errors).includes(invalidKey.keys.privateKey), false);

  const invalidPath = setup({ subscribeConfig: { path: "/../admin" } });
  assert.equal(invalidPath.RED.httpNode._router.stack.length, 0);
  assert.deepEqual(invalidPath.node.statusCalls[0], { fill: "red", shape: "ring", text: "invalid path" });
});
