"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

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
  assert.deepEqual(node.errors, ["1 of 2 notifications failed before sending: subscription keys are missing"]);
  const stored = (await store.list()).find((entry) => entry.id === "00000000000000ff");
  assert.equal(stored.failures, 1);
  assert.equal(stored.lastError, "subscription keys are missing");
  assert.equal(typeof (await store.get(devices[0].endpoint)).lastSuccessAt, "string");
});
