"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const registerSendNode = require("../nodes/web-push-send");
const { createFakeRed } = require("./helpers/fake-red");
const { createSubscription, createVapidKeys } = require("./helpers/fixtures");

function createMemoryStore(initial = []) {
  const entries = new Map(initial.map((s) => [s.endpoint, s]));
  return {
    entries,
    removed: [],
    async list() { return [...entries.values()]; },
    async count() { return entries.size; },
    async remove(endpoints) {
      this.removed.push(...endpoints);
      endpoints.forEach((e) => entries.delete(e));
      return endpoints.length;
    },
  };
}

function createConfigNode({ store = createMemoryStore(), problems = [] } = {}) {
  const keys = createVapidKeys();
  return {
    problems,
    store,
    getVapidDetails: () => ({ subject: "mailto:admin@example.invalid", ...keys }),
    subscriptionOptions: () => ({ allowAnyEndpoint: false }),
  };
}

function createSendNode({ configNode, sendPush, config = {} }) {
  const { RED, registeredTypes } = createFakeRed({ nodes: { "cfg-1": configNode } });
  registerSendNode(RED, { sendPush });
  const Node = registeredTypes.get("web-push send");
  return new Node({ id: "send-1", config: "cfg-1", title: "Node-RED", target: "all", ttl: "60", urgency: "normal", ...config });
}

async function input(node, msg) {
  const outputs = [];
  await new Promise((resolve, reject) => {
    node.handlers.get("input")(msg, (m) => outputs.push(m), (error) => (error ? reject(error) : resolve()));
  });
  return outputs;
}

test("sends to all stored subscriptions and forwards the original msg on output 1", async () => {
  const subscriptions = [createSubscription(), { ...createSubscription("web.push.apple.com"), appUrl: "https://nodered.example/web-push/", name: "iPhone" }];
  const configNode = createConfigNode({ store: createMemoryStore(subscriptions) });
  const calls = [];
  const node = createSendNode({
    configNode,
    sendPush: async (subscription, payload, options) => {
      calls.push({ subscription, payload: JSON.parse(payload), options });
      return { statusCode: 201 };
    },
  });

  const msg = { payload: "Door open", _msgid: "1", keep: { x: 1 } };
  const [outputs] = await input(node, msg);

  assert.equal(outputs[0], msg);
  assert.equal(outputs[1], null);
  assert.deepEqual(msg.keep, { x: 1 });
  assert.equal(msg.webPush.sent, 2);
  assert.equal(msg.webPush.failed, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.TTL, 60);
  assert.equal(calls[0].options.urgency, "normal");
  assert.equal(calls[0].options.vapidDetails.subject, "mailto:admin@example.invalid");
  assert.deepEqual(calls[0].payload, { notification: { title: "Node-RED", body: "Door open" } });
  assert.equal(calls[1].payload.web_push, 8030);
  assert.equal(calls[1].payload.notification.navigate, "https://nodered.example/web-push/");
  assert.deepEqual(msg.webPush.results.map((r) => r.endpointHost), ["fcm.googleapis.com", "web.push.apple.com"]);
  assert.equal(msg.webPush.results[1].name, "iPhone");
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 2" });
});

test("removes expired subscriptions from the store and still succeeds with partial delivery", async () => {
  const good = createSubscription();
  const gone = createSubscription();
  const store = createMemoryStore([good, gone]);
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    sendPush: async (subscription) => {
      if (subscription.endpoint === gone.endpoint) {
        throw Object.assign(new Error("Received unexpected response code"), { statusCode: 410, body: "secret body" });
      }
      return { statusCode: 201 };
    },
  });

  const [outputs] = await input(node, { payload: { title: "T", body: "B" } });
  const msg = outputs[0];
  assert.ok(msg);
  assert.equal(msg.webPush.sent, 1);
  assert.equal(msg.webPush.failed, 1);
  assert.deepEqual(msg.webPush.expired, [gone.endpoint]);
  assert.deepEqual(store.removed, [gone.endpoint]);
  assert.equal(msg.webPush.results[1].error, "push service answered HTTP 410");
  assert.equal(JSON.stringify(msg.webPush.results).includes(gone.endpoint), false, "results only name the host");
  assert.equal(JSON.stringify(msg.webPush).includes("secret body"), false);
});

test("uses msg.subscription without touching the store and reports expired endpoints", async () => {
  const store = createMemoryStore([createSubscription()]);
  const target = createSubscription();
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    config: { target: "msg" },
    sendPush: async () => { throw Object.assign(new Error("gone"), { statusCode: 404 }); },
  });

  const [outputs] = await input(node, { payload: "x", subscription: target });
  assert.equal(outputs[0], null);
  assert.deepEqual(outputs[1].webPush.expired, [target.endpoint]);
  assert.equal(outputs[1].webPush.error, "no notification was accepted");
  assert.deepEqual(store.removed, []);
});

test("invalid input goes to output 2 without contacting a push service", async () => {
  let called = false;
  const node = createSendNode({
    configNode: createConfigNode({ store: createMemoryStore([createSubscription()]) }),
    config: { title: "" },
    sendPush: async () => { called = true; return { statusCode: 201 }; },
  });

  const [outputs] = await input(node, { payload: "no title" });
  assert.equal(outputs[0], null);
  assert.equal(outputs[1].webPush.error, "notification title is missing");
  assert.equal(called, false);
});

test("rejects crafted subscriptions for internal hosts", async () => {
  let called = false;
  const node = createSendNode({
    configNode: createConfigNode(),
    config: { target: "msg" },
    sendPush: async () => { called = true; return { statusCode: 201 }; },
  });

  const [outputs] = await input(node, { payload: "x", subscription: createSubscription("169.254.169.254") });
  assert.equal(called, false);
  assert.equal(outputs[1].webPush.results[0].error, "subscription endpoint is not a known push service");
});

test("empty store, missing config and invalid config fail on output 2", async () => {
  const empty = createSendNode({ configNode: createConfigNode(), sendPush: async () => ({ statusCode: 201 }) });
  assert.equal((await input(empty, { payload: "x" }))[0][1].webPush.error, "no subscriptions");

  const invalid = createSendNode({ configNode: createConfigNode({ problems: ["bad key"] }), sendPush: async () => ({}) });
  assert.equal((await input(invalid, { payload: "x" }))[0][1].webPush.error, "web-push config is invalid");
  assert.deepEqual(invalid.statusCalls[0], { fill: "red", shape: "ring", text: "invalid config" });

  const { RED, registeredTypes } = createFakeRed();
  registerSendNode(RED, { sendPush: async () => ({}) });
  const missing = new (registeredTypes.get("web-push send"))({ id: "s", config: "nope" });
  assert.equal((await input(missing, { payload: "x" }))[0][1].webPush.error, "web-push config is missing");
});

test("network errors never leak the VAPID private key", async () => {
  const configNode = createConfigNode({ store: createMemoryStore([createSubscription()]) });
  const { privateKey } = configNode.getVapidDetails();
  const node = createSendNode({
    configNode,
    sendPush: async () => { throw new Error(`connect ECONNREFUSED ${privateKey}`); },
  });

  const [outputs] = await input(node, { payload: "x" });
  const text = JSON.stringify(outputs[1]) + JSON.stringify(node.errors) + JSON.stringify(node.warnings);
  assert.equal(text.includes(privateKey), false);
  assert.equal(outputs[1].webPush.results[0].error, "push service not reachable");
});
