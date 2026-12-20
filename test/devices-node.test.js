"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { SubscriptionStore } = require("../lib/subscription-store");
const registerDevicesNode = require("../nodes/web-push-devices");
const { createFakeRed } = require("./helpers/fake-red");
const { createSubscription } = require("./helpers/fixtures");

// A fixed local time, so the status texts are predictable.
const now = () => new Date(2026, 0, 2, 14, 32, 5);
const AT = "at 2 Jan 14:32:05";

/**
 * A devices node on the real store in a temporary folder, with one device
 * per name; an empty name gives a device without one.
 */
async function setup({ names = [], action, store, withoutConfig = false } = {}) {
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "web-push-devices-")), "store.json");
  const deviceStore = store || new SubscriptionStore({ filePath });
  const subscriptions = [];
  for (const name of names) {
    const subscription = name ? { ...createSubscription(), name } : createSubscription();
    subscriptions.push(subscription);
    await deviceStore.upsert(subscription);
  }

  const { RED, registeredTypes } = createFakeRed({ nodes: withoutConfig ? {} : { "cfg-1": { store: deviceStore } } });
  registerDevicesNode(RED, { now });
  const node = new (registeredTypes.get("web-push devices"))({ id: "devices-1", config: "cfg-1", action });
  const ids = store ? [] : (await deviceStore.list()).map((entry) => entry.id);
  return { node, store: deviceStore, filePath, subscriptions, ids };
}

/** Sends `msg` into the node. Resolves with what it forwarded and the error it reported, if any. */
function input(node, msg) {
  return new Promise((resolve) => {
    const outputs = [];
    node.handlers.get("input")(msg, (message) => outputs.push(message), (error) => resolve({ outputs, error }));
  });
}

const lastStatus = (node) => node.statusCalls.at(-1);
const names = (devices) => devices.map((device) => device.name);

test("lists the devices without keys or endpoints", async () => {
  const { node, store, subscriptions, ids } = await setup({ names: ["Tablet", "Phone", ""] });
  assert.deepEqual(node.statusCalls, [{ fill: "green", shape: "dot", text: "ready" }]);
  await store.setBlocked([ids[1]], true);
  await store.recordDeliveries([{ endpoint: subscriptions[0].endpoint, ok: false, error: "push service answered HTTP 403" }]);

  const msg = { payload: "anything", topic: "kept", devices: "Tablet" };
  const { outputs, error } = await input(node, msg);
  assert.equal(error, undefined);
  assert.equal(outputs.length, 1);
  // The message goes on as it came, with the list as its payload.
  assert.equal(outputs[0], msg);
  assert.equal(msg.topic, "kept");
  assert.deepEqual(msg.webPush, { action: "list" });
  assert.deepEqual(msg.payload.map(({ id, name, endpointHost, blocked, failures, lastError }) => ({ id, name, endpointHost, blocked, failures, lastError })), [
    { id: ids[0], name: "Tablet", endpointHost: "fcm.googleapis.com", blocked: false, failures: 1, lastError: "push service answered HTTP 403" },
    { id: ids[1], name: "Phone", endpointHost: "fcm.googleapis.com", blocked: true, failures: 0, lastError: undefined },
    { id: ids[2], name: undefined, endpointHost: "fcm.googleapis.com", blocked: false, failures: 0, lastError: undefined },
  ]);
  for (const device of msg.payload) {
    assert.equal(typeof device.createdAt, "string");
    assert.equal(typeof device.updatedAt, "string");
  }
  // Whoever reads a flow's debug output must not get the addresses that reach the devices.
  const text = JSON.stringify(msg);
  for (const subscription of subscriptions) {
    assert.equal(text.includes(new URL(subscription.endpoint).pathname), false);
    assert.equal(text.includes(subscription.keys.p256dh), false);
    assert.equal(text.includes(subscription.keys.auth), false);
  }
  assert.deepEqual(lastStatus(node), { fill: "green", shape: "dot", text: `3 devices ${AT}` });

  await store.removeByIds(ids.slice(1));
  await input(node, {});
  assert.deepEqual(lastStatus(node), { fill: "green", shape: "dot", text: `1 device ${AT}` });
  await store.removeByIds(ids);
  const empty = await input(node, {});
  assert.deepEqual(empty.outputs[0].payload, []);
  assert.deepEqual(lastStatus(node), { fill: "green", shape: "dot", text: `0 devices ${AT}` });
});

test("blocks, unblocks and removes the devices that msg.devices names", async () => {
  const { node, store, ids } = await setup({ names: ["Tablet", "Phone", "Guest", "Guest", ""], action: "block" });
  assert.equal(node.action, "block");

  // Names are compared without regard to case and surrounding white space.
  let { outputs, error } = await input(node, { devices: "  tablet " });
  assert.equal(error, undefined);
  assert.deepEqual(outputs[0].webPush, { action: "block", unknown: [] });
  assert.deepEqual(outputs[0].payload.map(({ id, name, blocked }) => ({ id, name, blocked })), [{ id: ids[0], name: "Tablet", blocked: true }]);
  assert.deepEqual(lastStatus(node), { fill: "green", shape: "dot", text: `blocked 1 ${AT}` });
  assert.deepEqual(await store.counts(), { total: 5, blocked: 1 });

  // A name nobody has is no error: the message goes on and says so.
  ({ outputs, error } = await input(node, { devices: ["Phone", "Nobody", ids[4]] }));
  assert.equal(error, undefined);
  assert.deepEqual(outputs[0].webPush, { action: "block", unknown: ["Nobody"] });
  assert.deepEqual(outputs[0].payload.map((device) => device.id), [ids[1], ids[4]]);
  assert.deepEqual(lastStatus(node), { fill: "yellow", shape: "dot", text: `blocked 2, unknown 1 ${AT}` });
  // The payload is the state afterwards, also for a device that was blocked before.
  ({ outputs } = await input(node, { devices: "Tablet,Phone" }));
  assert.deepEqual(outputs[0].payload.map((device) => device.blocked), [true, true]);
  assert.deepEqual(await store.counts(), { total: 5, blocked: 3 });

  // What a list returned can be handed on as it is: its devices are found by their ids.
  const unblock = (await setup({ store, action: "unblock" })).node;
  const listed = (await input((await setup({ store, action: "list" })).node, {})).outputs[0].payload;
  ({ outputs } = await input(unblock, { devices: listed.filter((device) => device.blocked) }));
  assert.deepEqual(outputs[0].webPush, { action: "unblock", unknown: [] });
  assert.deepEqual(outputs[0].payload.map(({ id, blocked }) => ({ id, blocked })), [ids[0], ids[1], ids[4]].map((id) => ({ id, blocked: false })));
  assert.deepEqual(lastStatus(unblock), { fill: "green", shape: "dot", text: `unblocked 3 ${AT}` });
  assert.deepEqual(await store.counts(), { total: 5, blocked: 0 });
  // An object is only found by its id, not by a name it carries.
  ({ outputs } = await input(node, { devices: [{ id: "ffffffffffffffff", name: "Tablet" }] }));
  assert.deepEqual(outputs[0].webPush.unknown, ["ffffffffffffffff"]);
  assert.deepEqual(outputs[0].payload, []);
  assert.deepEqual(lastStatus(node), { fill: "yellow", shape: "dot", text: `blocked 0, unknown 1 ${AT}` });
  // One device alone, such as the payload of a subscribe event, needs no list around it.
  ({ outputs, error } = await input(node, { devices: { id: ids[4], name: "Tablet", endpointHost: "fcm.googleapis.com" } }));
  assert.equal(error, undefined);
  assert.deepEqual(outputs[0].webPush, { action: "block", unknown: [] });
  assert.deepEqual(outputs[0].payload.map(({ id, blocked }) => ({ id, blocked })), [{ id: ids[4], blocked: true }]);
  assert.deepEqual(await store.counts(), { total: 5, blocked: 1 });
  await store.setBlocked([ids[4]], false);

  // A name that several devices share stands for all of them.
  const remove = (await setup({ store, action: "remove" })).node;
  ({ outputs, error } = await input(remove, { devices: "Guest" }));
  assert.equal(error, undefined);
  assert.deepEqual(names(outputs[0].payload), ["Guest", "Guest"]);
  assert.deepEqual(lastStatus(remove), { fill: "green", shape: "dot", text: `removed 2 ${AT}` });
  assert.deepEqual((await store.list()).map((entry) => entry.id), [ids[0], ids[1], ids[4]]);
  ({ outputs } = await input(remove, { devices: "Guest" }));
  assert.deepEqual(outputs[0].webPush, { action: "remove", unknown: ["Guest"] });
  assert.deepEqual(lastStatus(remove), { fill: "yellow", shape: "dot", text: `removed 0, unknown 1 ${AT}` });
  assert.equal(await store.count(), 3);
});

test("a change needs its devices named and never means all of them", async () => {
  for (const action of ["remove", "block", "unblock"]) {
    const { node, store } = await setup({ names: ["Tablet", "Phone"], action });
    const before = JSON.stringify(await store.list());
    const cases = [
      [undefined, "msg.devices is missing"],
      [null, "msg.devices is missing"],
      ["", "msg.devices names no device"],
      [" , ,", "msg.devices names no device"],
      [[], "msg.devices names no device"],
      [["Tablet", " "], "msg.devices contains an empty name"],
      [42, "msg.devices must be a name, a list of names or a list of devices"],
      [true, "msg.devices must be a name, a list of names or a list of devices"],
      [{ name: "Tablet" }, "msg.devices must be a name, a list of names or a list of devices"],
      [{ id: 42 }, "msg.devices must be a name, a list of names or a list of devices"],
      [["Tablet", 42], "msg.devices must be a name, a list of names or a list of devices"],
      [[{ name: "Tablet" }], "msg.devices must be a name, a list of names or a list of devices"],
      [Array.from({ length: 1001 }, (unused, index) => `Device ${index}`), "msg.devices names more than 1000 devices"],
    ];
    for (const [devices, expected] of cases) {
      const { outputs, error } = await input(node, { devices });
      assert.equal(error, expected, `${action} ${JSON.stringify(devices)?.slice(0, 40)}`);
      // An error ends the message, so that a Catch node can pick it up.
      assert.deepEqual(outputs, []);
      assert.deepEqual(lastStatus(node), { fill: "red", shape: "ring", text: `${expected} ${AT}` });
    }
    assert.equal(JSON.stringify(await store.list()), before);
  }
});

test("the action can come from the message", async () => {
  const { node, store, ids } = await setup({ names: ["Tablet", "Phone"], action: "msg" });

  let { outputs } = await input(node, { action: "list" });
  assert.deepEqual(names(outputs[0].payload), ["Tablet", "Phone"]);
  ({ outputs } = await input(node, { action: "block", devices: "Phone" }));
  assert.deepEqual(outputs[0].webPush, { action: "block", unknown: [] });
  assert.equal((await store.getById(ids[1])).blocked, true);
  ({ outputs } = await input(node, { action: "unblock", devices: [ids[1]] }));
  assert.equal((await store.getById(ids[1])).blocked, undefined);
  ({ outputs } = await input(node, { action: "remove", devices: "Tablet" }));
  assert.deepEqual((await store.list()).map((entry) => entry.id), [ids[1]]);

  for (const action of [undefined, "", "delete", "LIST", 5, ["list"], "msg"]) {
    const { outputs: none, error } = await input(node, { action, devices: "Phone" });
    assert.equal(error, "msg.action must be list, remove, block or unblock", String(action));
    assert.deepEqual(none, []);
  }
  assert.deepEqual(lastStatus(node), { fill: "red", shape: "ring", text: `msg.action must be list, remove, block or unblock ${AT}` });
  assert.equal(await store.count(), 1);

  // A node with an action of its own does not listen to msg.action.
  const list = (await setup({ store, action: "list" })).node;
  ({ outputs } = await input(list, { action: "remove", devices: "Phone" }));
  assert.deepEqual(outputs[0].webPush, { action: "list" });
  assert.equal(await store.count(), 1);
  // Without a setting, or with one that does not exist, the node lists.
  assert.equal((await setup({ store })).node.action, "list");
  assert.equal((await setup({ store, action: "destroy" })).node.action, "list");
});

test("reports a failing store and a missing config", async () => {
  // A folder in the place of the store file.
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "web-push-devices-")), "store.json");
  fs.mkdirSync(filePath);
  const { node } = await setup({ action: "list", store: new SubscriptionStore({ filePath }) });
  const failed = await input(node, {});
  assert.match(failed.error, /^subscription store: EISDIR: /);
  assert.deepEqual(failed.outputs, []);
  assert.deepEqual(lastStatus(node), { fill: "red", shape: "ring", text: `store error ${AT}` });

  // Anything but a file system error is only named by its kind: it could carry file content.
  const secret = "https://fcm.googleapis.com/fcm/send/secret-address";
  const odd = await setup({ action: "remove", store: { list: async () => { throw new TypeError(secret); } } });
  const unexpected = await input(odd.node, { devices: "Tablet" });
  assert.equal(unexpected.error, "subscription store: unexpected error (TypeError)");
  assert.equal(JSON.stringify(odd.node.statusCalls).includes(secret), false);

  const lonely = await setup({ withoutConfig: true });
  assert.deepEqual(lonely.node.statusCalls, [{ fill: "red", shape: "ring", text: "missing config" }]);
  const refused = await input(lonely.node, {});
  assert.equal(refused.error, "web-push config is missing");
  assert.deepEqual(refused.outputs, []);
  assert.deepEqual(lonely.node.statusCalls, [{ fill: "red", shape: "ring", text: "missing config" }]);
});

test("works with the input signature of older Node-RED versions", async () => {
  const { node } = await setup({ names: ["Tablet"], action: "msg" });
  const handler = node.handlers.get("input");

  await handler({ action: "list" });
  assert.equal(node.sent.length, 1);
  assert.deepEqual(names(node.sent[0].payload), ["Tablet"]);

  await handler({ action: "remove" });
  assert.deepEqual(node.errors, ["msg.devices is missing"]);
  assert.equal(node.sent.length, 1);
});
