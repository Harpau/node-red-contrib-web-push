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

// A fixed local time, so the status texts are predictable.
const now = () => new Date(2026, 0, 2, 14, 32, 5);
const NIGHT = new Date(2026, 11, 20, 3, 4, 5);

function createSendNode({ configNode, sendPush, config = {}, clock = now }) {
  const { RED, registeredTypes } = createFakeRed({ nodes: { "cfg-1": configNode } });
  registerSendNode(RED, { sendPush, now: clock });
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
  assert.deepEqual(node.statusCalls[0], { fill: "green", shape: "dot", text: "ready" });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 2 at 2 Jan 14:32:05" });
});

test("the status time has the format of the Node-RED log", async () => {
  const node = createSendNode({
    configNode: createConfigNode({ store: createMemoryStore([createSubscription()]) }),
    sendPush: async () => ({ statusCode: 201 }),
    clock: () => NIGHT,
  });
  await input(node, { payload: "x" });
  // Day without and time with leading zeros, as in "20 Dec 03:04:05 - [info] ...".
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 1 at 20 Dec 03:04:05" });
});

test("the status shows the last result with its day and time, not a running total", async () => {
  const good = createSubscription();
  const bad = createSubscription();
  let failing = new Set([bad.endpoint]);
  const node = createSendNode({
    configNode: createConfigNode({ store: createMemoryStore([good, bad]) }),
    sendPush: async (subscription) => {
      if (failing.has(subscription.endpoint)) {
        throw Object.assign(new Error("Received unexpected response code"), { statusCode: 500 });
      }
      return { statusCode: 201 };
    },
  });

  await input(node, { payload: "one fails" });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "yellow", shape: "dot", text: "sent 1, failed 1 at 2 Jan 14:32:05" });

  failing = new Set([good.endpoint, bad.endpoint]);
  await input(node, { payload: "both fail" });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "dot", text: "failed 2 at 2 Jan 14:32:05" });

  // One failure does not stick: the next good message shows green again.
  failing = new Set();
  await input(node, { payload: "both arrive" });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 2 at 2 Jan 14:32:05" });

  await input(node, { payload: { title: "T", url: "/relative" } });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "notification url must be an absolute URL at 2 Jan 14:32:05" });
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

  // Data that cannot travel as JSON is an error of the input, not of a push service.
  const cyclic = {};
  cyclic.self = cyclic;
  const [refused] = await input(node, { payload: { title: "T", data: cyclic } });
  assert.equal(refused[0], null);
  assert.deepEqual(refused[1].webPush, { sent: 0, failed: 0, expired: [], results: [], error: "notification data must be a JSON value" });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "notification data must be a JSON value at 2 Jan 14:32:05" });
  assert.equal(called, false);
  assert.deepEqual(node.errors, []);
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

test("names network problems by their kind", async () => {
  const errors = [
    Object.assign(new Error("getaddrinfo ENOTFOUND fcm.googleapis.com"), { code: "ENOTFOUND", syscall: "getaddrinfo" }),
    new Error("Socket timeout"),
    Object.assign(new Error("odd"), { code: "not a code: secret" }),
  ];
  const expected = ["push service not reachable (ENOTFOUND)", "push service timed out", "push service not reachable"];
  for (const [index, error] of errors.entries()) {
    const node = createSendNode({
      configNode: createConfigNode({ store: createMemoryStore([createSubscription()]) }),
      sendPush: async () => { throw error; },
    });
    const [outputs] = await input(node, { payload: "x" });
    assert.equal(outputs[1].webPush.results[0].error, expected[index]);
    assert.deepEqual(node.errors, [], "problems of a push service are no entries for the log");
  }
});

test("failures on this machine are named as such and their cause is logged without secrets", async () => {
  const subscriptions = [createSubscription(), createSubscription()];
  const configNode = createConfigNode({ store: createMemoryStore(subscriptions) });
  const { privateKey } = configNode.getVapidDetails();
  const node = createSendNode({
    configNode,
    // What lib/push-client.js raises when a message cannot be encrypted or signed.
    sendPush: async (subscription) => {
      const cause = new Error(`bad input ${privateKey} ${subscription.keys.auth} ${subscription.endpoint}`);
      throw Object.assign(new Error("push message could not be prepared", { cause }), { local: true });
    },
  });

  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(outputs[1].webPush.results.map((r) => r.error), ["push message could not be prepared", "push message could not be prepared"]);
  assert.deepEqual(node.errors, ["2 of 2 notifications failed before sending: bad input [redacted] [redacted] [redacted]"]);
  const text = JSON.stringify(outputs[1]) + JSON.stringify(node.errors);
  assert.equal(text.includes(privateKey), false);
  assert.equal(text.includes(subscriptions[0].keys.auth), false);
  assert.equal(text.includes(subscriptions[0].endpoint), false);
});

test("a stored entry that is no usable subscription is named and logged", async () => {
  const good = createSubscription();
  // As it could be left by a file that was edited by hand.
  const withoutKeys = { endpoint: createSubscription().endpoint, name: "Old tablet" };
  const offCurve = { ...createSubscription("web.push.apple.com"), keys: { ...good.keys, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString("base64url") } };
  const calls = [];
  const sendPush = async (subscription) => { calls.push(subscription.endpoint); return { statusCode: 201 }; };

  const node = createSendNode({ configNode: createConfigNode({ store: createMemoryStore([good, withoutKeys, offCurve, { ...withoutKeys, endpoint: createSubscription().endpoint }]) }), sendPush });
  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(calls, [good.endpoint]);
  assert.deepEqual(outputs[0].webPush.results, [
    { endpointHost: "fcm.googleapis.com", ok: true, statusCode: 201 },
    { ok: false, endpointHost: "fcm.googleapis.com", error: "subscription keys are missing" },
    { ok: false, endpointHost: "web.push.apple.com", error: "subscription key p256dh is invalid" },
    { ok: false, endpointHost: "fcm.googleapis.com", error: "subscription keys are missing" },
  ]);
  assert.deepEqual(node.errors, [
    "2 of 4 notifications failed before sending: subscription keys are missing",
    "1 of 4 notifications failed before sending: subscription key p256dh is invalid",
  ]);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "yellow", shape: "dot", text: "sent 1, failed 3 at 2 Jan 14:32:05" });

  // What a flow passes in msg.subscription is its own input: it gets the answer, the log stays quiet.
  const fromMsg = createSendNode({ configNode: createConfigNode(), config: { target: "msg" }, sendPush });
  const [refused] = await input(fromMsg, { payload: "x", subscription: [withoutKeys, offCurve] });
  assert.deepEqual(refused[1].webPush.results.map((r) => r.error), ["subscription keys are missing", "subscription key p256dh is invalid"]);
  assert.deepEqual(fromMsg.errors, []);
});

test("an unreadable subscription store is not blamed on the push service", async () => {
  const store = createMemoryStore();
  store.list = async () => {
    throw Object.assign(new Error("EACCES: permission denied, open '/data/web-push/cfg.json'"), { code: "EACCES", syscall: "open" });
  };
  let called = false;
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    sendPush: async () => { called = true; return { statusCode: 201 }; },
  });

  const [outputs] = await input(node, { payload: "x" });
  assert.equal(outputs[0], null);
  assert.equal(outputs[1].webPush.error, "subscription store could not be read");
  assert.deepEqual(node.errors, ["subscription store: EACCES: permission denied, open '/data/web-push/cfg.json'"]);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "subscription store could not be read at 2 Jan 14:32:05" });
  assert.equal(called, false);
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
