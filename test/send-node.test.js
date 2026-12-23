"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { DeliveryOrder } = require("../lib/delivery");
const { MessageHistory } = require("../lib/message-history");
const { SubscriptionStore } = require("../lib/subscription-store");
const registerSendNode = require("../nodes/web-push-send");
const { createFakeRed } = require("./helpers/fake-red");
const { createSubscription, createVapidKeys } = require("./helpers/fixtures");

function createMemoryStore(initial = []) {
  const entries = new Map(initial.map((s) => [s.endpoint, s]));
  return {
    entries,
    removed: [],
    recorded: [],
    async list() { return [...entries.values()]; },
    async get(endpoint) { return entries.get(endpoint); },
    async count() { return entries.size; },
    async remove(endpoints) {
      this.removed.push(...endpoints);
      endpoints.forEach((e) => entries.delete(e));
      return endpoints.length;
    },
    async recordDeliveries(outcomes) {
      this.recorded.push(...outcomes);
    },
  };
}

/**
 * The real store in a temporary folder with one device per name; an empty
 * name gives a device without one. Returns the store and its entries.
 */
async function createDeviceStore(names, options = {}) {
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "web-push-send-")), "store.json");
  const store = new SubscriptionStore({ filePath, statsFlushDelayMs: 3_600_000, ...options });
  for (const name of names) {
    await store.upsert(name ? { ...createSubscription(), name } : createSubscription());
  }
  return { store, filePath, devices: await store.list() };
}

const accept = async () => ({ statusCode: 201 });
const refuse = (statusCode) => Object.assign(new Error("Received unexpected response code"), { statusCode });

function createConfigNode({ store = createMemoryStore(), problems = [], clickUrl } = {}) {
  const keys = createVapidKeys();
  return {
    problems,
    store,
    clickUrl,
    deliveryOrder: new DeliveryOrder(),
    messageHistory: new MessageHistory({ size: 0 }),
    listFor: async () => undefined,
    kept: [],
    async keepMessage(message, endpoint) {
      this.kept.push({ message, endpoint });
    },
    getVapidDetails: () => ({ subject: "mailto:admin@example.invalid", ...keys }),
    subscriptionOptions: () => ({ pushServices: [] }),
  };
}

/** Time that only passes while the node waits for a repeated attempt; `waits` lists how long, in milliseconds. */
function createTiming() {
  const timing = {
    waits: [],
    elapsed: 0,
    clock: () => timing.elapsed,
    async wait(ms) {
      timing.waits.push(ms);
      timing.elapsed += ms;
      return true;
    },
  };
  return timing;
}

// A fixed local time, so the status texts are predictable.
const now = () => new Date(2026, 0, 2, 14, 32, 5);
const NIGHT = new Date(2026, 11, 20, 3, 4, 5);

/** `red` is what Node-RED has next to the nodes: `context`, `env` and `contextError` of the stand-in. */
function createSendNode({ configNode, sendPush, config = {}, clock = now, red = {}, timing = createTiming() }) {
  const { RED, registeredTypes } = createFakeRed({ nodes: { "cfg-1": configNode }, ...red });
  registerSendNode(RED, { sendPush, now: clock, timing });
  const Node = registeredTypes.get("web-push send");
  const node = new Node({ id: "send-1", config: "cfg-1", title: "Node-RED", target: "all", ttl: "60", urgency: "normal", ...config });
  // What the node asked Node-RED to read, for the tests of its sources.
  node.propertyReads = RED.propertyReads;
  return node;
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

  await input(node, { payload: { title: "T", icon: "/relative.png" } });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "notification icon must be an absolute URL at 2 Jan 14:32:05" });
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
  // An expired subscription is removed, not counted as a failure of its device.
  assert.deepEqual(store.recorded, [{ endpoint: good.endpoint, ok: true, error: undefined }]);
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
    "2 of 4 notifications failed before sending: subscription keys are missing (fcm.googleapis.com)",
    "1 of 4 notifications failed before sending: subscription key p256dh is invalid (web.push.apple.com)",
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

test("blocked devices get nothing and are no failures", async () => {
  const { store, devices } = await createDeviceStore(["Phone", "Guest", "Tablet"]);
  await store.setBlocked([devices[1].id], true);
  const calls = [];
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    sendPush: async (subscription) => { calls.push(subscription.endpoint); return { statusCode: 201 }; },
  });

  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(calls.sort(), [devices[0].endpoint, devices[2].endpoint].sort());
  assert.equal(outputs[0].webPush.sent, 2);
  assert.equal(outputs[0].webPush.failed, 0);
  assert.deepEqual(outputs[0].webPush.results.map((result) => result.name), ["Phone", "Tablet"]);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 2 at 2 Jan 14:32:05" });
  assert.equal((await store.get(devices[1].endpoint)).lastSuccessAt, undefined);

  // With only blocked devices left the message fails, and the reason says why.
  await store.setBlocked([devices[0].id, devices[2].id], true);
  const [blocked] = await input(node, { payload: "x" });
  assert.equal(blocked[0], null);
  assert.deepEqual(blocked[1].webPush, { sent: 0, failed: 0, expired: [], results: [], error: "all devices are blocked" });
  assert.equal(calls.length, 2);
});

test("sends to the devices named in the node or in msg.devices", async () => {
  const { store, devices } = await createDeviceStore(["Phone", "Hall", "hall", ""]);
  const [phone, hall, secondHall, nameless] = devices;
  const calls = [];
  const sendPush = async (subscription) => { calls.push(subscription.endpoint); return { statusCode: 201 }; };
  const node = createSendNode({ configNode: createConfigNode({ store }), sendPush, config: { target: "devices", devices: "phone, Garage" } });
  const sentTo = async (msg) => {
    calls.length = 0;
    const [outputs] = await input(node, { payload: "x", ...msg });
    return { endpoints: [...calls].sort(), webPush: (outputs[0] || outputs[1]).webPush, output: outputs[0] ? 1 : 2 };
  };

  // The node setting, without regard to case. A name without a device is reported.
  let result = await sentTo({});
  assert.deepEqual(result.endpoints, [phone.endpoint]);
  assert.equal(result.output, 1);
  assert.deepEqual(result.webPush.unknown, ["Garage"]);
  assert.deepEqual(result.webPush.results, [{ endpointHost: "fcm.googleapis.com", name: "Phone", ok: true, statusCode: 201, id: phone.id }]);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "yellow", shape: "dot", text: "sent 1, unknown 1 at 2 Jan 14:32:05" });

  // msg.devices takes the place of the setting. A name reaches every device that has it.
  result = await sentTo({ devices: "HALL" });
  assert.deepEqual(result.endpoints, [hall.endpoint, secondHall.endpoint].sort());
  assert.deepEqual(result.webPush.unknown, []);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 2 at 2 Jan 14:32:05" });

  // A list may mix names, ids and devices as the devices node lists them.
  result = await sentTo({ devices: ["Phone", nameless.id, { id: hall.id, name: "ignored" }] });
  assert.deepEqual(result.endpoints, [phone.endpoint, hall.endpoint, nameless.endpoint].sort());
  assert.equal(result.webPush.sent, 3);

  // One device alone works too: the payload of a subscribe event answers that device.
  result = await sentTo({ devices: { name: "Hall", endpointHost: "fcm.googleapis.com", id: secondHall.id } });
  assert.deepEqual(result.endpoints, [secondHall.endpoint]);
  assert.deepEqual(result.webPush.unknown, []);

  // Nobody matches: the message fails and no device gets it.
  result = await sentTo({ devices: ["Garage", "Cellar"] });
  assert.deepEqual(result.endpoints, []);
  assert.equal(result.output, 2);
  assert.deepEqual(result.webPush, { sent: 0, failed: 0, expired: [], results: [], error: "no device matches", unknown: ["Garage", "Cellar"] });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "no device matches at 2 Jan 14:32:05" });

  // A blocked device is skipped; if it is the only match, the reason says so.
  await store.setBlocked([hall.id], true);
  result = await sentTo({ devices: "hall" });
  assert.deepEqual(result.endpoints, [secondHall.endpoint]);
  await store.setBlocked([secondHall.id], true);
  result = await sentTo({ devices: "hall" });
  assert.deepEqual(result.endpoints, []);
  assert.deepEqual(result.webPush, { sent: 0, failed: 0, expired: [], results: [], error: "all matching devices are blocked", unknown: [] });
});

test("an empty or invalid msg.devices never sends to everyone", async () => {
  const { store } = await createDeviceStore(["Phone", "Hall"]);
  let called = 0;
  const sendPush = async () => { called += 1; return { statusCode: 201 }; };
  const configNode = createConfigNode({ store });
  const withSetting = createSendNode({ configNode, sendPush, config: { target: "devices", devices: "Phone" } });
  const withoutSetting = createSendNode({ configNode, sendPush, config: { target: "devices" } });

  const refused = [
    ["", "msg.devices names no device"],
    [" , ", "msg.devices names no device"],
    [[], "msg.devices names no device"],
    [["Phone", ""], "msg.devices contains an empty name"],
    [5, "msg.devices must be a name, a list of names or a list of devices"],
    [{ name: "Phone" }, "msg.devices must be a name, a list of names or a list of devices"],
    [[null], "msg.devices must be a name, a list of names or a list of devices"],
  ];
  for (const [devices, error] of refused) {
    // The setting of the node does not step in for a value that a flow set.
    const [outputs] = await input(withSetting, { payload: "x", devices });
    assert.equal(outputs[0], null, JSON.stringify(devices));
    assert.deepEqual(outputs[1].webPush, { sent: 0, failed: 0, expired: [], results: [], error, unknown: [] });
  }
  // Without msg.devices the setting counts; if it is empty too, nothing is sent.
  for (const devices of [undefined, null]) {
    const [outputs] = await input(withoutSetting, { payload: "x", devices });
    assert.equal(outputs[1].webPush.error, "Devices names no device");
  }
  assert.equal(called, 0);
  assert.deepEqual(withSetting.errors, []);

  // The other targets do not look at msg.devices.
  const toAll = createSendNode({ configNode, sendPush });
  const [outputs] = await input(toAll, { payload: "x", devices: "Phone" });
  assert.equal(outputs[0].webPush.sent, 2);
  assert.equal("unknown" in outputs[0].webPush, false);
});

test("msg.pushOptions sets TTL, urgency and topic for one message", async () => {
  const calls = [];
  const node = createSendNode({
    configNode: createConfigNode({ store: createMemoryStore([createSubscription()]) }),
    config: { ttl: "86400", urgency: "normal", topic: "door" },
    sendPush: async (subscription, payload, options) => { calls.push(options); return { statusCode: 201 }; },
  });
  const optionsFor = async (pushOptions) => {
    await input(node, { payload: "x", pushOptions });
    const { TTL, urgency, topic } = calls.at(-1);
    return { TTL, urgency, topic };
  };

  assert.deepEqual(await optionsFor(undefined), { TTL: 86400, urgency: "normal", topic: "door" });
  assert.deepEqual(await optionsFor({ ttl: 300, urgency: "high" }), { TTL: 300, urgency: "high", topic: "door" });
  assert.deepEqual(await optionsFor({ topic: "" }), { TTL: 86400, urgency: "normal", topic: undefined });
  // The next message without options uses the node settings again.
  assert.deepEqual(await optionsFor(undefined), { TTL: 86400, urgency: "normal", topic: "door" });
  assert.equal(calls.at(-1).timeout, 15000);
  assert.equal(calls.at(-1).vapidDetails.subject, "mailto:admin@example.invalid");

  const before = calls.length;
  for (const [pushOptions, error] of [
    [{ urgency: "urgent" }, "urgency must be very-low, low, normal or high"],
    [{ urgancy: "high" }, "msg.pushOptions has an unknown key: urgancy"],
    ["high", "msg.pushOptions must be an object"],
  ]) {
    const [outputs] = await input(node, { payload: "x", pushOptions });
    assert.equal(outputs[0], null);
    assert.equal(outputs[1].webPush.error, error);
  }
  assert.equal(calls.length, before, "an invalid option stops the message before anything is sent");
  // msg.topic belongs to the flow, for example to MQTT; it is no push option.
  assert.deepEqual(await (async () => { await input(node, { payload: "x", topic: "home/door/front" }); return calls.at(-1).topic; })(), "door");
});

test("keeps for each stored device what happened to its notifications", async () => {
  const times = ["2026-01-02T10:00:00.000Z", "2026-01-02T11:00:00.000Z"];
  const { store, filePath, devices } = await createDeviceStore(["Good", "Refused", "Gone", "Offline"]);
  store.now = () => new Date(times[0]);
  const [good, refused, gone, offline] = devices;
  const answers = new Map([
    [refused.endpoint, () => { throw refuse(403); }],
    [gone.endpoint, () => { throw refuse(410); }],
    [offline.endpoint, () => { throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }); }],
  ]);
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    sendPush: async (subscription) => (answers.get(subscription.endpoint) || (() => ({ statusCode: 201 })))(),
  });

  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(outputs[0].webPush.results.map(({ name, id, ok }) => ({ name, id, ok })), [
    { name: "Good", id: good.id, ok: true },
    { name: "Refused", id: refused.id, ok: false },
    { name: "Gone", id: gone.id, ok: false },
    { name: "Offline", id: offline.id, ok: false },
  ]);
  assert.deepEqual(outputs[0].webPush.expired, [gone.endpoint]);

  // The expired device is gone, the others carry the outcome.
  let stored = Object.fromEntries((await store.list()).map((entry) => [entry.name, entry]));
  assert.deepEqual(Object.keys(stored), ["Good", "Refused", "Offline"]);
  assert.equal(stored.Good.lastSuccessAt, times[0]);
  assert.equal("failures" in stored.Good, false);
  assert.deepEqual(
    { failures: stored.Refused.failures, lastFailureAt: stored.Refused.lastFailureAt, lastError: stored.Refused.lastError, lastSuccessAt: stored.Refused.lastSuccessAt },
    { failures: 1, lastFailureAt: times[0], lastError: "push service answered HTTP 403", lastSuccessAt: undefined },
  );
  assert.equal(stored.Offline.lastError, "push service not reachable (ENOTFOUND)");

  // The removal is written at once, the times wait for the next write.
  const onDisk = JSON.parse(fs.readFileSync(filePath, "utf8")).subscriptions;
  assert.deepEqual(onDisk.map((entry) => entry.name), ["Good", "Refused", "Offline"]);

  // The next message counts on, and a success ends the row of failures.
  store.now = () => new Date(times[1]);
  answers.delete(offline.endpoint);
  await input(node, { payload: "x" });
  stored = Object.fromEntries((await store.list()).map((entry) => [entry.name, entry]));
  assert.equal(stored.Refused.failures, 2);
  assert.equal(stored.Refused.lastFailureAt, times[1]);
  assert.equal("failures" in stored.Offline, false);
  assert.equal(stored.Offline.lastSuccessAt, times[1]);
  assert.equal(stored.Good.lastSuccessAt, times[1]);

  await store.close();
  const written = JSON.parse(fs.readFileSync(filePath, "utf8")).subscriptions.find((entry) => entry.name === "Refused");
  assert.equal(written.failures, 2);
  assert.equal(JSON.stringify(outputs[0].webPush.results).includes(good.endpoint), false);
});

test("a store that cannot note the outcome does not hold up the message", async () => {
  const subscription = createSubscription();
  const store = createMemoryStore([subscription]);
  const secret = "content of the store file";
  const failures = [
    Object.assign(new Error("EIO: i/o error, write"), { code: "EIO", syscall: "write" }),
    new TypeError(secret),
  ];
  store.recordDeliveries = async () => { throw failures.shift(); };
  const node = createSendNode({ configNode: createConfigNode({ store }), sendPush: accept });

  for (const expected of ["delivery times could not be noted: EIO: i/o error, write", "delivery times could not be noted: unexpected error (TypeError)"]) {
    const [outputs] = await input(node, { payload: "x" });
    // The push service has the notification; that is what the flow has to hear.
    assert.equal(outputs[0].webPush.sent, 1);
    assert.equal(outputs[1], null);
    assert.equal(node.warnings.at(-1), expected);
  }
  assert.equal(node.warnings.length, 2);
  assert.deepEqual(node.errors, []);
  assert.equal(JSON.stringify(node.warnings).includes(secret), false);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "sent 1 at 2 Jan 14:32:05" });
});

test("expired devices are removed when a message was sent by name", async () => {
  const { store, devices } = await createDeviceStore(["Phone", "Tablet"]);
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    config: { target: "devices" },
    sendPush: async () => { throw refuse(404); },
  });
  const [outputs] = await input(node, { payload: "x", devices: "phone" });
  assert.deepEqual(outputs[1].webPush.expired, [devices[0].endpoint]);
  assert.deepEqual((await store.list()).map((entry) => entry.name), ["Tablet"]);
});

test("subscriptions from msg.subscription leave the store alone", async () => {
  const { store, devices } = await createDeviceStore(["Phone"]);
  const before = JSON.stringify(await store.list());
  const node = createSendNode({ configNode: createConfigNode({ store }), config: { target: "msg" }, sendPush: accept });

  // Even a subscription that is also in the store, and one that carries an id.
  const [outputs] = await input(node, { payload: "x", subscription: [{ endpoint: devices[0].endpoint, keys: devices[0].keys, id: devices[0].id }] });
  assert.deepEqual(outputs[0].webPush.results, [{ endpointHost: "fcm.googleapis.com", ok: true, statusCode: 201 }]);
  assert.equal(JSON.stringify(await store.list()), before);

  const failing = createSendNode({ configNode: createConfigNode({ store }), config: { target: "msg" }, sendPush: async () => { throw refuse(410); } });
  await input(failing, { payload: "x", subscription: devices[0] });
  assert.equal(JSON.stringify(await store.list()), before);
  // An empty list is still "no subscriptions".
  const [empty] = await input(node, { payload: "x", subscription: [] });
  assert.equal(empty[1].webPush.error, "no subscriptions");
});

test("a stored entry that cannot be used is noted with the entry", async () => {
  const { store, devices } = await createDeviceStore(["Phone"]);
  // As it could be left by a file that was edited by hand.
  const broken = { endpoint: createSubscription().endpoint, name: "Old tablet", id: "00000000000000ff" };
  store.entries.set(broken.endpoint, broken);
  const node = createSendNode({ configNode: createConfigNode({ store }), sendPush: accept });

  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(outputs[0].webPush.results[1], { ok: false, endpointHost: "fcm.googleapis.com", error: "subscription keys are missing", id: "00000000000000ff" });
  assert.deepEqual(node.errors, ["1 of 2 notifications failed before sending: subscription keys are missing (fcm.googleapis.com)"]);
  const stored = (await store.list()).find((entry) => entry.id === "00000000000000ff");
  assert.equal(stored.failures, 1);
  assert.equal(stored.lastError, "subscription keys are missing");
  assert.equal(typeof (await store.get(devices[0].endpoint)).lastSuccessAt, "string");
});

/** A send node with one device, and the notifications that reached the push service. */
function createSourcedNode(config, red) {
  const sent = [];
  const node = createSendNode({
    configNode: createConfigNode({ store: createMemoryStore([createSubscription()]) }),
    sendPush: async (subscription, payload) => {
      sent.push(JSON.parse(payload).notification);
      return { statusCode: 201 };
    },
    config,
    red,
  });
  return { node, sent };
}

test("title, click URL and icon can come from the message, the context or the environment", async () => {
  const { node, sent } = createSourcedNode(
    { title: "topic", titleType: "msg", url: "pushUrl", urlType: "flow", icon: "PUSH_ICON", iconType: "env" },
    { context: { flow: { pushUrl: "https://nodered.example/ui/" } }, env: { PUSH_ICON: "https://nodered.example/icon.png" } },
  );
  assert.deepEqual(node.defaultTypes, { title: "msg", url: "flow", icon: "env" });

  const [outputs] = await input(node, { topic: "Alarm", payload: "Water in the cellar" });
  assert.deepEqual(node.propertyReads, [{ value: "topic", type: "msg" }, { value: "pushUrl", type: "flow" }, { value: "PUSH_ICON", type: "env" }]);
  assert.equal(outputs[1], null);
  assert.deepEqual(sent[0], {
    title: "Alarm",
    body: "Water in the cellar",
    navigate: "https://nodered.example/ui/",
    icon: "https://nodered.example/icon.png",
  });

  // What msg.payload sets still comes first.
  await input(node, { topic: "Alarm", payload: { title: "From the payload", body: "x", url: "https://nodered.example/other/", icon: "https://nodered.example/other.png" } });
  assert.deepEqual(sent[1], {
    title: "From the payload",
    body: "x",
    navigate: "https://nodered.example/other/",
    icon: "https://nodered.example/other.png",
  });

  // A property below the top level of the message, and the global context.
  const nested = createSourcedNode(
    { title: "event.title", titleType: "msg", url: "site", urlType: "global", icon: "", iconType: "str" },
    { context: { global: { site: "https://nodered.example/" } } },
  );
  await input(nested.node, { event: { title: "Door" }, payload: "open" });
  assert.deepEqual(nested.sent[0], { title: "Door", body: "open", navigate: "https://nodered.example/" });

  // A number or a truth value is written out, as in msg.payload.
  const number = createSourcedNode({ title: "count", titleType: "msg" });
  await input(number.node, { count: 3, payload: "x" });
  assert.equal(number.sent[0].title, "3");
});

test("what a source does not have counts as not set", async () => {
  const failed = async (node, msg) => {
    const [outputs] = await input(node, msg);
    assert.equal(outputs[0], null);
    return outputs[1].webPush.error;
  };

  // No title anywhere is the same error as with an empty Title field.
  const { node, sent } = createSourcedNode({ title: "topic", titleType: "msg", url: "pushUrl", urlType: "flow", icon: "PUSH_ICON", iconType: "env" });
  assert.equal(await failed(node, { payload: "x" }), "notification title is missing");
  assert.equal(await failed(node, { topic: "", payload: "x" }), "notification title is missing");
  assert.equal(await failed(node, { topic: null, payload: "x" }), "notification title is missing");
  // Without a click URL and an icon the notification simply has none.
  await input(node, { topic: "Alarm", payload: "x" });
  assert.deepEqual(sent[0], { title: "Alarm", body: "x" });
  // A title in msg.payload is enough.
  await input(node, { payload: { title: "T", body: "x" } });
  assert.deepEqual(sent[1], { title: "T", body: "x" });

  // A parent that is missing, a name that is no path and an empty name.
  for (const title of ["event.title", "event..title", "", "   "]) {
    const broken = createSourcedNode({ title, titleType: "msg" });
    assert.equal(await failed(broken.node, { payload: "x" }), "notification title is missing", title);
    await input(broken.node, { payload: { title: "T", body: "x" } });
    assert.equal(broken.sent.length, 1, title);
    // A field without a name is not even asked of Node-RED.
    assert.equal(broken.node.propertyReads.length, title.trim() === "" ? 0 : 2, title);
  }

  // A context key that Node-RED cannot work out: it throws instead of answering.
  const brokenKey = createSourcedNode({ title: "T", url: "pages[msg.", urlType: "flow" });
  await input(brokenKey.node, { payload: "x" });
  assert.deepEqual(brokenKey.sent[0], { title: "T", body: "x" });
  assert.deepEqual(brokenKey.node.propertyReads, [{ value: "pages[msg.", type: "flow" }]);
  assert.deepEqual(brokenKey.node.errors, []);

  // A context store that does not answer.
  const noStore = createSourcedNode({ title: "T", url: "pushUrl", urlType: "flow" }, { contextError: new Error("Unknown context store") });
  await input(noStore.node, { payload: "x" });
  assert.deepEqual(noStore.sent[0], { title: "T", body: "x" });
  assert.deepEqual(noStore.node.errors, []);
});

test("the tag of the node goes with every notification that names none", async () => {
  // With a source in use for another field, and without any.
  for (const config of [{ title: "topic", titleType: "msg" }, { title: "Laundry" }]) {
    const { node, sent } = createSourcedNode({ tag: "laundry", ...config });
    await input(node, { topic: "Laundry", payload: "done" });
    assert.deepEqual(sent[0], { title: "Laundry", body: "done", tag: "laundry" });
    await input(node, { topic: "Laundry", payload: { body: "done", tag: "dryer" } });
    assert.deepEqual(sent[1], { title: "Laundry", body: "done", tag: "dryer" });
  }
});

test("a value of the wrong kind from a source is refused like one in msg.payload", async () => {
  const errorOf = async (config, red, msg = { payload: "x" }) => {
    const { node, sent } = createSourcedNode(config, red);
    const [outputs] = await input(node, msg);
    assert.equal(sent.length, 0);
    assert.equal(outputs[0], null);
    // The status says what was wrong, with the time.
    assert.equal(node.statusCalls.at(-1).text, `${outputs[1].webPush.error} at 2 Jan 14:32:05`);
    return outputs[1].webPush.error;
  };

  assert.equal(await errorOf({ title: "t", titleType: "flow" }, { context: { flow: { t: { text: "T" } } } }), "notification title must be a string");
  assert.equal(await errorOf({ title: "T", url: "u", urlType: "global" }, { context: { global: { u: "ui/" } } }), "notification url must be an absolute URL or a path such as /dashboard");
  assert.equal(await errorOf({ title: "T", icon: "ICON", iconType: "env" }, { env: { ICON: "ftp://nodered.example/icon.png" } }), "notification icon must use http or https");
  assert.equal(await errorOf({ title: "T", url: "link", urlType: "msg" }, {}, { link: ["https://nodered.example/"], payload: "x" }), "notification url must be a string");
});

test("nodes saved before the choice existed read their fields as text", async () => {
  // No types at all, as in a flow of version 0.6.0, and types the editor does not offer.
  for (const types of [{}, { titleType: "jsonata", urlType: "", iconType: 5 }, { titleType: "str", urlType: "str", iconType: "str" }]) {
    const { node, sent } = createSourcedNode(
      { title: "topic", url: "https://nodered.example/ui/", icon: "https://nodered.example/icon.png", ...types },
      { context: { flow: { topic: "from the context" } }, env: { topic: "from the environment" } },
    );
    assert.deepEqual(node.defaultTypes, { title: "str", url: "str", icon: "str" });
    await input(node, { topic: "from the message", payload: "x" });
    assert.deepEqual(sent[0], { title: "topic", body: "x", navigate: "https://nodered.example/ui/", icon: "https://nodered.example/icon.png" });
  }
});

test("a click target can be a path on the server of each device", async () => {
  const home = { ...createSubscription(), appUrl: "https://nodered.example/web-push/" };
  const away = { ...createSubscription("web.push.apple.com"), appUrl: "https://push.example:8443/red/web-push/" };
  // A subscription from a flow of its own, which names no page.
  const unknown = createSubscription();
  const sent = [];
  const nodeWith = ({ clickUrl, ...config }) => createSendNode({
    configNode: createConfigNode({ store: createMemoryStore([home, away, unknown]), clickUrl }),
    sendPush: async (subscription, payload) => {
      sent.push(JSON.parse(payload));
      return { statusCode: 201 };
    },
    config,
  });
  const targets = async (node, payload = "x") => {
    sent.length = 0;
    const [outputs] = await input(node, { payload });
    assert.equal(outputs[1], null, outputs[1]?.webPush.error);
    // Declarative Web Push needs a full address; the service worker completes a path.
    assert.deepEqual(sent.map((message) => message.web_push === 8030), sent.map(({ notification }) => /^https:/.test(notification.navigate ?? "")));
    return sent.map(({ notification }) => notification.navigate);
  };

  // Nothing set anywhere: a tap opens the page of the device, as before.
  assert.deepEqual(await targets(nodeWith({})), [home.appUrl, away.appUrl, undefined]);
  // The config node stands in for every send node that names nothing.
  const pathOf = (path) => [`https://nodered.example${path}`, `https://push.example:8443${path}`, path];
  for (const url of [undefined, "", "  "]) {
    assert.deepEqual(await targets(nodeWith({ clickUrl: "/dashboard", url })), pathOf("/dashboard"), JSON.stringify(url));
  }
  assert.deepEqual(await targets(nodeWith({ clickUrl: "/dashboard", url: "link", urlType: "msg" })), pathOf("/dashboard"));
  // The send node comes first, and msg.payload before that.
  const node = nodeWith({ clickUrl: "/dashboard", url: "/ui/#/2" });
  assert.deepEqual(await targets(node), pathOf("/ui/#/2"));
  assert.deepEqual(await targets(node, { body: "x", url: "/alarm?id=7" }), pathOf("/alarm?id=7"));
  assert.deepEqual(await targets(node, { body: "x", url: "https://wiki.example/alarm" }), Array(3).fill("https://wiki.example/alarm"));
  // An empty url in the payload asks for the page again.
  assert.deepEqual(await targets(node, { body: "x", url: "" }), [home.appUrl, away.appUrl, undefined]);
});

/** The time and the TTL of every request a send node makes, by the name of the device. */
function createRepeatingNode({ names = ["Phone"], answer, config, store: givenStore, configNode: givenConfig, timing = createTiming() }) {
  const requests = [];
  const store = givenStore ?? createMemoryStore(names.map((name) => ({ ...createSubscription(), name })));
  const configNode = givenConfig ?? createConfigNode({ store });
  const node = createSendNode({
    configNode,
    timing,
    config: { ttl: "86400", ...config },
    sendPush: async (subscription, payload, options) => {
      const request = { name: subscription.name, at: timing.elapsed / 1000, ttl: options.TTL, body: JSON.parse(payload).notification.body };
      requests.push(request);
      const result = answer(request, requests.filter(({ name, body }) => name === request.name && body === request.body).length);
      if (result instanceof Error) {
        throw result;
      }
      return { statusCode: 201 };
    },
  });
  return { node, requests, store, configNode, timing };
}

const networkError = (code) => Object.assign(new Error("text of a foreign error"), { code });

test("what failed for a passing reason is tried again, at most twice and within a minute", async () => {
  const passing = [
    refuse(429), refuse(500), refuse(502), refuse(503), refuse(504), new Error("Socket timeout"),
    ...["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "ETIMEDOUT", "EPIPE"].map(networkError),
  ];
  for (const error of passing) {
    // It works again at the second attempt.
    const second = createRepeatingNode({ answer: (request, attempt) => (attempt === 1 ? error : undefined) });
    const [outputs] = await input(second.node, { payload: "x" });
    const label = error.statusCode ?? error.code ?? error.message;
    assert.deepEqual(second.requests.map(({ at }) => at), [0, 10], label);
    assert.deepEqual(outputs[0].webPush.results, [{ endpointHost: "fcm.googleapis.com", name: "Phone", ok: true, statusCode: 201, attempts: 2 }], label);
    assert.deepEqual(second.node.statusCalls.slice(1).map(({ fill, shape, text }) => `${fill} ${shape} ${text}`), [
      "blue dot sending", "blue ring retrying 1", "green dot sent 1 at 2 Jan 14:32:05",
    ], label);
    // The device list only hears of the end.
    assert.deepEqual(second.store.recorded.map(({ ok }) => ok), [true], label);

    // It never works: the third attempt was the last.
    const never = createRepeatingNode({ answer: () => error });
    const [failed] = await input(never.node, { payload: "x" });
    assert.deepEqual(never.requests.map(({ at }) => at), [0, 10, 45], label);
    assert.equal(failed[1].webPush.results[0].attempts, 3, label);
    assert.equal(failed[1].webPush.error, "no notification was accepted", label);
    assert.deepEqual(never.store.recorded.map(({ ok }) => ok), [false], label);
    assert.equal(never.store.recorded.length, 1, "three attempts are one failure");
  }
});

test("what would fail again is not repeated", async () => {
  const lasting = [
    ...[400, 401, 403, 404, 410, 413].map(refuse),
    networkError("CERT_HAS_EXPIRED"), networkError("ERR_TLS_CERT_ALTNAME_INVALID"), new Error("odd"),
    Object.assign(new Error("push message could not be prepared"), { local: true, code: "ETIMEDOUT" }),
  ];
  for (const error of lasting) {
    const { node, requests, timing } = createRepeatingNode({ answer: () => error });
    const [outputs] = await input(node, { payload: "x" });
    const label = error.statusCode ?? error.code ?? error.message;
    assert.equal(requests.length, 1, label);
    assert.deepEqual(timing.waits, [], label);
    assert.equal("attempts" in outputs[1].webPush.results[0], false, label);
  }
});

test("only the devices that were not reached are tried again", async () => {
  const { node, requests } = createRepeatingNode({
    names: ["A", "B", "C", "D"],
    answer: ({ name }, attempt) => {
      if (name === "B") return attempt < 3 ? refuse(503) : undefined;
      if (name === "C") return refuse(410);
      if (name === "D") return attempt < 2 ? networkError("ENOTFOUND") : undefined;
      return undefined;
    },
  });
  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(requests.map(({ name, at }) => `${name} ${at}`), ["A 0", "B 0", "C 0", "D 0", "B 10", "D 10", "B 45"]);
  assert.deepEqual(outputs[0].webPush.results.map(({ name, ok, attempts }) => ({ name, ok, attempts })), [
    { name: "A", ok: true, attempts: undefined },
    { name: "B", ok: true, attempts: 3 },
    { name: "C", ok: false, attempts: undefined },
    { name: "D", ok: true, attempts: 2 },
  ]);
  assert.deepEqual(node.statusCalls.filter(({ text }) => text.startsWith("retrying")).map(({ text }) => text), ["retrying 2", "retrying 1"]);
});

test("a push service that names a pause gets it, or is not asked again", async () => {
  const askFor = (retryAfter) => Object.assign(refuse(429), { headers: { "retry-after": retryAfter } });
  const timesFor = async (retryAfter) => {
    const { node, requests, timing } = createRepeatingNode({ answer: (request, attempt) => (attempt === 1 ? askFor(retryAfter) : undefined) });
    await input(node, { payload: "x" });
    return { at: requests.map(({ at }) => at), waited: timing.elapsed / 1000 };
  };
  assert.deepEqual(await timesFor("5"), { at: [0, 10], waited: 10 });
  // Too long for the second attempt, but in time for the third.
  assert.deepEqual(await timesFor("30"), { at: [0, 45], waited: 45 });
  // Longer than the message is held back: there is nothing to wait for.
  assert.deepEqual(await timesFor("120"), { at: [0], waited: 0 });
  // A date, and texts that are neither.
  assert.deepEqual(await timesFor(new Date(Date.now() + 25_000).toUTCString()), { at: [0, 45], waited: 45 });
  assert.deepEqual(await timesFor(new Date(Date.now() + 3_600_000).toUTCString()), { at: [0], waited: 0 });
  assert.deepEqual(await timesFor(new Date(Date.now() - 60_000).toUTCString()), { at: [0, 10], waited: 10 });
  assert.deepEqual(await timesFor("soon"), { at: [0, 10], waited: 10 });
});

test("a message is not repeated beyond its time to live", async () => {
  const requestsWith = async (ttl) => {
    const { node, requests } = createRepeatingNode({ answer: () => refuse(503), config: { ttl } });
    await input(node, { payload: "x" });
    return requests.map(({ at, ttl: sent }) => `${at}:${sent}`);
  };
  // "Deliver at once or drop."
  assert.deepEqual(await requestsWith("0"), ["0:0"]);
  assert.deepEqual(await requestsWith("10"), ["0:10"]);
  // The seconds that have passed count as well.
  assert.deepEqual(await requestsWith("30"), ["0:30", "10:20"]);
  assert.deepEqual(await requestsWith("60"), ["0:60", "10:50", "45:15"]);
  // Without a TTL the push library uses its own.
  assert.deepEqual(await requestsWith(""), ["0:undefined", "10:undefined", "45:undefined"]);
});

test("no attempt starts later than a minute after the first", async () => {
  // Every request takes as long as the node waits for an answer.
  const timing = createTiming();
  const names = Array.from({ length: 25 }, (value, index) => `Device ${index}`);
  const slow = createRepeatingNode({ names, timing, answer: () => new Error("Socket timeout") });
  const node = createSendNode({
    configNode: slow.configNode,
    timing,
    sendPush: async () => {
      // Ten requests run side by side, so the first of ten moves the clock.
      timing.running = (timing.running ?? 0) + 1;
      if (timing.running % 10 === 1) timing.elapsed += 15_000;
      timing.last = timing.elapsed;
      throw new Error("Socket timeout");
    },
  });
  const [outputs] = await input(node, { payload: "x" });
  // Three rounds of ten took 45 seconds. After the pause there was time for
  // one more round, and what did not fit into the minute was left alone.
  assert.deepEqual(timing.waits, [5000]);
  const attempts = outputs[1].webPush.results.map((result) => result.attempts ?? 1);
  assert.ok(attempts.includes(2) && attempts.includes(1), JSON.stringify(attempts));
  assert.ok(timing.last <= 75_000, `the last request ended after ${timing.last} ms`);
});

test("a device that was blocked or removed in the meantime is not tried again", async () => {
  const { store, devices } = await createDeviceStore(["A", "B", "C"]);
  const timing = createTiming();
  const wait = timing.wait;
  timing.wait = async (ms) => {
    if (timing.waits.length === 0) {
      await store.setBlocked([devices[0].id], true);
      await store.removeByIds([devices[1].id]);
    }
    return wait(ms);
  };
  const { node, requests } = createRepeatingNode({ store, timing, answer: () => refuse(503) });
  const [outputs] = await input(node, { payload: "x" });
  assert.deepEqual(requests.map(({ name, at }) => `${name} ${at}`), ["A 0", "B 0", "C 0", "C 10", "C 45"]);
  assert.deepEqual(outputs[1].webPush.results.map(({ error }) => error), Array(3).fill("push service answered HTTP 503"));

  // A device that the flow brings along is in no store, so the store has no say.
  const guest = createRepeatingNode({ names: [], config: { target: "msg" }, answer: (request, attempt) => (attempt === 1 ? refuse(503) : undefined) });
  const [guestOutputs] = await input(guest.node, { payload: "x", subscription: { ...createSubscription(), name: "Guest" } });
  assert.deepEqual(guest.requests.map(({ name, at }) => `${name} ${at}`), ["Guest 0", "Guest 10"]);
  assert.equal(guestOutputs[0].webPush.results[0].attempts, 2);
});

test("a repeated message does not undo a newer one with the same tag or topic", async () => {
  const run = async ({ older, newer }) => {
    const store = createMemoryStore([{ ...createSubscription(), name: "Phone" }]);
    const configNode = createConfigNode({ store });
    const timing = createTiming();
    const arrived = [];
    // The alarm and the all-clear come from two send nodes of one config node.
    const second = createRepeatingNode({ configNode, answer: ({ body }) => { arrived.push(body); return undefined; } });
    const first = createRepeatingNode({
      configNode,
      timing: { ...timing, clock: () => timing.elapsed, async wait(ms) {
        if (timing.elapsed === 0) await input(second.node, newer);
        return timing.wait(ms);
      } },
      answer: ({ body }, attempt) => {
        if (attempt === 1) return refuse(503);
        arrived.push(body);
        return undefined;
      },
    });
    const [outputs] = await input(first.node, older);
    return { arrived, result: (outputs[0] ?? outputs[1]).webPush.results[0], recorded: store.recorded.map(({ ok }) => ok) };
  };

  const replaced = { endpointHost: "fcm.googleapis.com", name: "Phone", ok: false, statusCode: 503, expired: false, error: "replaced by a newer message" };
  assert.deepEqual(await run({ older: { payload: { body: "Alarm", tag: "smoke" } }, newer: { payload: { body: "All clear", tag: "smoke" } } }), {
    arrived: ["All clear"],
    result: replaced,
    // The device itself was reached: no failure is noted for it.
    recorded: [true],
  });
  assert.deepEqual((await run({
    older: { payload: "Alarm", pushOptions: { topic: "smoke" } }, newer: { payload: "All clear", pushOptions: { topic: "smoke" } },
  })).arrived, ["All clear"]);

  // Messages that say nothing about each other both arrive.
  for (const [older, newer] of [
    [{ payload: "One" }, { payload: "Two" }],
    [{ payload: { body: "One", tag: "a" } }, { payload: { body: "Two", tag: "b" } }],
    [{ payload: { body: "One", tag: "a" } }, { payload: "Two", pushOptions: { topic: "a" } }],
  ]) {
    const { arrived, result } = await run({ older, newer });
    assert.deepEqual(arrived, ["Two", "One"]);
    assert.equal(result.attempts, 2);
  }
});

test("a repeated message does not stop a newer one that has not arrived yet", async () => {
  const configNode = createConfigNode({ store: createMemoryStore([{ ...createSubscription(), name: "Phone" }]) });
  const arrived = [];
  const answer = ({ body }, attempt) => {
    if (attempt === 1) return refuse(503);
    arrived.push(body);
    return undefined;
  };
  // The all-clear comes while the alarm waits, and fails at first just like it.
  const allClearWaits = Promise.withResolvers();
  const alarmArrived = Promise.withResolvers();
  const second = createRepeatingNode({
    configNode,
    answer,
    timing: { ...createTiming(), async wait() {
      allClearWaits.resolve();
      await alarmArrived.promise;
      return true;
    } },
  });
  let allClear;
  const first = createRepeatingNode({
    configNode,
    answer,
    timing: { ...createTiming(), async wait() {
      allClear = input(second.node, { payload: { body: "All clear", tag: "smoke" } });
      await allClearWaits.promise;
      return true;
    } },
  });
  const [alarmOutputs] = await input(first.node, { payload: { body: "Alarm", tag: "smoke" } });
  alarmArrived.resolve();
  const [allClearOutputs] = await allClear;
  assert.deepEqual(arrived, ["Alarm", "All clear"]);
  for (const [msg] of [alarmOutputs, allClearOutputs]) {
    assert.deepEqual(msg.webPush.results.map(({ ok, attempts }) => ({ ok, attempts })), [{ ok: true, attempts: 2 }]);
  }
});

test("a message that is done is forgotten", async () => {
  // Otherwise the list of messages under way would grow with every message.
  const configNode = createConfigNode({ store: createMemoryStore([createSubscription()]) });
  const { deliveryOrder } = configNode;
  const begun = [];
  deliveryOrder.begin = (labels) => {
    begun.push(DeliveryOrder.prototype.begin.call(deliveryOrder, labels));
    return begun.at(-1);
  };
  const { node } = createRepeatingNode({ configNode, answer: () => undefined });
  await input(node, { payload: { body: "One", tag: "door" } });
  await input(node, { payload: { body: "Two", tag: "door" } });
  assert.equal(begun.length, 2);
  assert.equal(begun[0].replacedAt.size, 0, "the first message was still looked at");
});

test("a node that closes does not keep a message waiting", async (t) => {
  const warnings = [];
  const noteWarning = (warning) => warnings.push(`${warning.name}: ${warning.message}`);
  process.on("warning", noteWarning);
  t.after(() => process.off("warning", noteWarning));

  // With the real clock: the test would take 45 seconds if the node waited.
  // Many messages may wait at once, more than Node.js expects of an event.
  const { node, requests } = createRepeatingNode({ answer: () => refuse(503), timing: {} });
  const messages = Array.from({ length: 12 }, () => input(node, { payload: "x" }));
  while (node.statusCalls.filter(({ text }) => text.startsWith("retrying")).length < messages.length) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await new Promise((resolve) => node.handlers.get("close")(resolve));
  for (const [outputs] of await Promise.all(messages)) {
    assert.equal(outputs[1].webPush.results[0].error, "push service answered HTTP 503");
  }
  assert.equal(requests.length, messages.length);
  assert.deepEqual(warnings.filter((warning) => warning.startsWith("MaxListeners")), []);
  // The status belongs to the node that took over.
  assert.deepEqual(node.statusCalls.at(-1), { fill: "blue", shape: "ring", text: "retrying 1" });
});

test("a message is kept for each device as soon as a push service accepted it", async () => {
  const { store, devices } = await createDeviceStore(["Phone", "Tablet", "Old", "Broken"]);
  const [phone, tablet, old, broken] = devices;
  const configNode = createConfigNode({ store });
  const attempts = [];
  const node = createSendNode({
    configNode,
    config: { url: "https://nodered.example/ui" },
    sendPush: async ({ endpoint }) => {
      attempts.push(endpoint);
      if (endpoint === old.endpoint) {
        throw refuse(410);
      }
      if (endpoint === broken.endpoint) {
        throw refuse(403);
      }
      if (endpoint === tablet.endpoint && attempts.filter((attempt) => attempt === endpoint).length === 1) {
        // The phone has it already, while the tablet waits for its second attempt.
        throw refuse(503);
      }
      if (endpoint === tablet.endpoint) {
        assert.deepEqual(configNode.kept.map((entry) => entry.endpoint), [phone.endpoint]);
      }
      return { statusCode: 201 };
    },
  });
  await input(node, { payload: { title: "Alarm", body: "Cellar" } });
  assert.deepEqual(configNode.kept.map(({ endpoint }) => endpoint), [phone.endpoint, tablet.endpoint]);
  // One message for both, with what a person reads and where a tap leads.
  const [{ message }, { message: second }] = configNode.kept;
  assert.equal(second, message);
  assert.deepEqual(
    { at: message.at, title: message.title, body: message.body, url: message.url },
    { at: now().toISOString(), title: "Alarm", body: "Cellar", url: "https://nodered.example/ui" },
  );
});

test("a message for msg.subscription is offered to the history by its address", async () => {
  const configNode = createConfigNode();
  const node = createSendNode({ configNode, config: { target: "msg" }, sendPush: accept });
  const { endpoint, keys } = createSubscription();
  await input(node, { payload: "Hello", subscription: { endpoint: endpoint.replace("https://fcm.googleapis.com", "HTTPS://FCM.googleapis.com:443"), keys } });
  // The way the store writes it, so that a device of the store is found.
  assert.deepEqual(configNode.kept.map((entry) => entry.endpoint), [endpoint]);
});

test("each device gets the number of its unread messages, asked right before every attempt", async () => {
  const { store, devices } = await createDeviceStore(["Tablet", "Phone"]);
  const configNode = createConfigNode({ store });
  const events = [];
  const nameOf = (endpoint) => devices.find((device) => device.endpoint === endpoint).name;
  const numbers = { Tablet: 3, Phone: 7 };
  configNode.listFor = async (message, endpoint) => {
    events.push(`ask ${nameOf(endpoint)}`);
    numbers[nameOf(endpoint)] += 1;
    return { url: "https://nodered.example/push/", badge: numbers[nameOf(endpoint)] };
  };
  configNode.keepMessage = async (message, endpoint) => { events.push(`keep ${nameOf(endpoint)}`); };
  configNode.messageHistory.withdraw = (message, { endpoint }) => { events.push(`over ${nameOf(endpoint)}`); };
  let failures = 1;
  const node = createSendNode({
    configNode,
    sendPush: async ({ endpoint }, payload) => {
      const { app_badge: outside, notification } = JSON.parse(payload);
      assert.equal(outside, notification.app_badge);
      assert.equal(notification.navigate, "https://nodered.example/push/");
      events.push(`send ${nameOf(endpoint)} ${outside}`);
      if (nameOf(endpoint) === "Phone" && failures > 0) {
        failures -= 1;
        throw refuse(503);
      }
      return accept();
    },
  });
  await input(node, { payload: "Door open" });
  const of = (name) => events.filter((event) => event.split(" ")[1] === name);
  assert.deepEqual(of("Tablet"), ["ask Tablet", "send Tablet 4", "keep Tablet", "over Tablet"]);
  assert.deepEqual(of("Phone"), ["ask Phone", "send Phone 8", "over Phone", "ask Phone", "send Phone 9", "keep Phone", "over Phone"]);

  // The number of the flow comes first.
  events.length = 0;
  await input(node, { payload: { body: "Door open", badge: 1 }, devices: "Tablet" });
  assert.ok(events.includes("send Tablet 1"), events.join(", "));
});

test("a tap opens the list or the click URL, as the node or the message says", async () => {
  const page = "https://nodered.example/push/";
  const { store } = await createDeviceStore(["Tablet"]);
  /** The addresses that a tap opens, for each payload sent by a node with this setting. */
  const opened = async (config, payloads, listFor = async () => ({ url: page, badge: 1 })) => {
    const configNode = Object.assign(createConfigNode({ store }), { listFor });
    const sent = [];
    const node = createSendNode({
      configNode,
      config: { url: "https://nodered.example/ui", ...config },
      sendPush: async (subscription, payload) => {
        sent.push(JSON.parse(payload).notification.navigate);
        return accept();
      },
    });
    for (const payload of payloads) {
      await input(node, { payload });
    }
    // Whatever a tap opens, the message is kept for the list, with its click URL.
    assert.equal(configNode.kept.length, payloads.length);
    return { sent, urls: configNode.kept.map(({ message }) => message.url) };
  };
  const target = "https://nodered.example/ui";
  const payloads = ["text", { body: "x" }, { body: "x", tapOpens: "list" }, { body: "x", tapOpens: "url" }];
  // A node of an older flow has no such setting.
  for (const config of [{}, { tapOpens: "list" }]) {
    assert.deepEqual(await opened(config, payloads), { sent: [page, page, page, target], urls: Array(4).fill(target) });
  }
  assert.deepEqual(await opened({ tapOpens: "url" }, payloads), { sent: [target, target, page, target], urls: Array(4).fill(target) });
  // Without a click URL there is only the page, and without a list only the click URL.
  assert.deepEqual((await opened({ tapOpens: "url", url: "" }, ["text"])).sent, [page]);
  assert.deepEqual((await opened({ tapOpens: "list" }, ["text"], async () => undefined)).sent, [target]);
});

test("a message with an unknown tapOpens is not sent", async () => {
  const { store } = await createDeviceStore(["Tablet"]);
  const node = createSendNode({
    configNode: createConfigNode({ store }),
    sendPush: async () => assert.fail("nothing may be sent"),
  });
  const [outputs] = await input(node, { payload: { body: "x", tapOpens: "dashboard" } });
  assert.equal(outputs[0], null);
  assert.equal(outputs[1].webPush.error, "notification tapOpens must be list or url");
});
