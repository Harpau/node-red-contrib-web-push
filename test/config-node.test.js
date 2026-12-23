"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const registerConfigNode = require("../nodes/web-push-config");
const { LocalSendError, generateVapidKeys } = require("../lib/push-client");
const { SubscriptionStore } = require("../lib/subscription-store");
const { normalizeVapidKey, validateVapidDetails } = require("../lib/vapid");
const { createFakeRed, createFakeResponse, createJsonRequest, createStreamRequest } = require("./helpers/fake-red");
const { createSubscription, createVapidKeys } = require("./helpers/fixtures");

const DEVICES_ROUTE = "/webpush-admin/:config/devices";
const ACTION_ROUTE = "/webpush-admin/:config/devices/:device/:action";
const UNKNOWN_ID = "ffffffffffffffff";
const APP_URL = "https://nodered.example/push/";

/**
 * A config node "cfg" with the routes of the device list. `sendPush` stands in
 * for the push library, `clock` returns the times the store notes.
 */
function setupDevices({ sendPush, now, clock, configOverrides = {} } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-config-"));
  const nodes = {};
  const { RED, registeredTypes } = createFakeRed({ nodes, settings: { userDir } });
  // Like the real one, but it shows which permission a route asks for.
  RED.auth.needsPermission = (permission) => Object.assign((req, res, next) => next(), { permission });

  const storeFile = path.join(userDir, "web-push", "cfg.json");
  const store = clock ? new SubscriptionStore({ filePath: storeFile, now: clock }) : undefined;
  registerConfigNode(RED, { sendPush, now, store });

  const keys = createVapidKeys();
  nodes.cfg = new (registeredTypes.get("web-push config"))({
    id: "cfg",
    subject: "mailto:admin@example.invalid",
    publicKey: keys.publicKey,
    credentials: { privateKey: keys.privateKey },
    ...configOverrides,
  });
  return { RED, node: nodes.cfg, nodes, keys, storeFile };
}

async function call(handler, req) {
  const res = createFakeResponse();
  await handler(req, res);
  return res;
}

function listDevices(RED, config = "cfg") {
  return call(RED.httpAdmin.find("GET", DEVICES_ROUTE), { params: { config }, headers: {} });
}

/** What the editor sends for a button of the device list. */
function act(RED, device, action, body = {}, { config = "cfg", headers } = {}) {
  const req = createJsonRequest(body, headers);
  req.params = { config, device, action };
  return call(RED.httpAdmin.find("POST", ACTION_ROUTE), req);
}

/** The same request without a body, which no parser has touched. */
function actWithoutBody(RED, device, action) {
  const req = createStreamRequest(undefined, { params: { config: "cfg", device, action } });
  return call(RED.httpAdmin.find("POST", ACTION_ROUTE), req);
}

/** Adds devices to the store of the node and returns their ids, in the same order. */
async function addDevices(node, ...subscriptions) {
  const ids = [];
  for (const subscription of subscriptions) {
    ids.push((await node.store.upsertEntry(subscription)).entry.id);
  }
  return ids;
}

/** A clock that returns the given times one after the other. */
const clockOf = (...times) => () => new Date(times.shift());
const storedDevices = (storeFile) => JSON.parse(fs.readFileSync(storeFile, "utf8")).subscriptions;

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
  assert.equal(node.getVapidDetails().privateKey, keys.privateKey);
  assert.equal(Object.values(node).some((value) => value === keys.privateKey), false);
});

test("a node saved before a field existed works without it", () => {
  const { node } = setupDevices();
  assert.deepEqual(node.problems, []);
  assert.deepEqual(node.warnings, []);
  assert.equal(node.clickUrl, undefined);
  assert.deepEqual(node.pushServices, []);
  assert.equal(node.messageHistory.size, 20);
  // Nor does the switch of older versions leave a trace, as long as it was off.
  assert.deepEqual(setupDevices({ configOverrides: { allowAnyEndpoint: false } }).node.warnings, []);
});

test("a click URL that is no address is reported and ignored", () => {
  for (const clickUrl of ["dashboard", "//evil.example", "/\\evil.example", "javascript:alert(1)", "https://"]) {
    const { node } = setupDevices({ configOverrides: { clickUrl } });
    assert.equal(node.clickUrl, undefined, clickUrl);
    assert.equal(node.warnings.length, 1, clickUrl);
    assert.match(node.warnings[0], /^click URL must .*: it is ignored, and a tap opens the subscription page$/);
    // A mistake here must not keep an alarm from being sent.
    assert.deepEqual(node.problems, [], clickUrl);
  }
  for (const clickUrl of ["", "  ", " /dashboard ", "https://nodered.example/dashboard"]) {
    const { node } = setupDevices({ configOverrides: { clickUrl } });
    assert.equal(node.clickUrl, clickUrl.trim() || undefined);
    assert.deepEqual(node.warnings, []);
  }
});

test("a push service is allowed by its name, and nothing by the switch of older versions", async () => {
  const sent = [];
  const sendPush = async (subscription) => { sent.push(subscription.endpoint); return { statusCode: 201 }; };
  const own = { ...createSubscription("push.example.com:8443"), name: "Own" };
  const other = { ...createSubscription("push.example.net"), name: "Other" };

  const named = setupDevices({
    configOverrides: { pushServices: "push.example.com:8443, user:secret@push.example.net" },
    sendPush,
  });
  assert.deepEqual(named.node.pushServices, ["push.example.com:8443"]);
  // The position is enough to find the entry, and no password reaches the log.
  assert.deepEqual(named.node.warnings, ["push services: entry 2 of the list names no host and is ignored"]);
  assert.deepEqual(named.node.problems, []);
  const [ownId, otherId] = await addDevices(named.node, own, other);
  assert.equal((await act(named.RED, ownId, "test")).body.ok, true);
  assert.equal((await act(named.RED, otherId, "test")).body.error, "subscription endpoint is not a known push service");
  assert.deepEqual(sent, [own.endpoint]);

  const old = setupDevices({ configOverrides: { allowAnyEndpoint: true }, sendPush });
  assert.deepEqual(old.node.warnings, ["push services: only the ones named in the config node are allowed now, next to those of the known browsers"]);
  const [id] = await addDevices(old.node, own);
  assert.equal((await act(old.RED, id, "test")).body.error, "subscription endpoint is not a known push service");
  assert.equal(sent.length, 1);
});

test("the editor endpoint generates a key pair", async () => {
  const { RED } = createFakeRed();
  registerConfigNode(RED, { generateVapidKeys: async () => ({ publicKey: "pub", privateKey: "priv" }) });
  const res = createFakeResponse();
  await RED.httpAdmin.find("POST", "/web-push/vapid-keys")({}, res);
  assert.deepEqual(res.body, { publicKey: "pub", privateKey: "priv" });
});

test("the device list shows names, push services and times, never keys or endpoints", async () => {
  const times = [
    "2026-03-01T08:00:00.000Z",
    "2026-03-02T08:00:00.000Z",
    "2026-03-03T08:00:00.000Z",
    "2026-03-04T08:00:00.000Z",
    "2026-03-05T08:00:00.000Z",
    "2026-03-06T08:00:00.000Z",
  ];
  const { RED, node, nodes, storeFile } = setupDevices({ clock: clockOf(...times) });
  const phone = createSubscription();
  const tablet = createSubscription("web.push.apple.com");
  const guest = createSubscription("updates.push.services.mozilla.com");
  const [guestId, phoneId, tabletId] = await addDevices(node, createSubscription(), { ...phone, name: "Phone" }, { ...tablet, name: "Tablet", appUrl: APP_URL });
  // A renewed subscription moves to the end of the store. The list still shows the oldest device first.
  await node.store.upsertEntry(guest, { replacesEndpoint: (await node.store.getById(guestId)).endpoint });
  assert.deepEqual(storedDevices(storeFile).map((entry) => entry.id), [phoneId, tabletId, guestId]);
  await node.store.setBlocked([guestId], true);
  await node.store.recordDeliveries([{ endpoint: phone.endpoint, ok: true }]);
  await node.store.recordDeliveries([{ endpoint: tablet.endpoint, ok: false, error: "push service answered HTTP 403" }]);

  const res = await listDevices(RED);
  assert.equal(res.statusCode, 200);
  // A list of devices is nothing a browser or a proxy should keep.
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body, {
    maxSubscriptions: 20,
    devices: [
      { id: guestId, endpointHost: "updates.push.services.mozilla.com", blocked: true, createdAt: times[0], updatedAt: times[3], failures: 0 },
      { id: phoneId, name: "Phone", endpointHost: "fcm.googleapis.com", blocked: false, createdAt: times[1], updatedAt: times[1], lastSuccessAt: times[4], failures: 0 },
      {
        id: tabletId,
        name: "Tablet",
        endpointHost: "web.push.apple.com",
        blocked: false,
        createdAt: times[2],
        updatedAt: times[2],
        failures: 1,
        lastFailureAt: times[5],
        lastError: "push service answered HTTP 403",
      },
    ],
  });

  // The endpoint is the address that reaches a device: it stays on the server, like the keys.
  const text = JSON.stringify(res.body);
  for (const subscription of [phone, tablet, guest]) {
    assert.equal(text.includes(new URL(subscription.endpoint).pathname), false);
    assert.equal(text.includes(subscription.keys.p256dh), false);
    assert.equal(text.includes(subscription.keys.auth), false);
  }
  assert.equal(text.includes("nodered.example"), false);

  const unknown = await listDevices(RED, "missing");
  assert.equal(unknown.statusCode, 404);
  assert.deepEqual(unknown.body, { error: "config node not found" });
  // Any other node is no config node, even if it has a store.
  nodes.other = { id: "other", store: node.store, maxSubscriptions: 5 };
  assert.equal((await listDevices(RED, "other")).statusCode, 404);
  assert.equal((await act(RED, phoneId, "block", {}, { config: "other" })).statusCode, 404);
  assert.equal((await node.store.getById(phoneId)).blocked, undefined);
});

test("the device list renames, blocks, unblocks and removes devices", async () => {
  const { RED, node, storeFile } = setupDevices();
  const [tabletId, phoneId] = await addDevices(node, { ...createSubscription(), name: "Tablet" }, { ...createSubscription(), name: "Phone" });

  // A new name is cleaned like one a device sends.
  const renamed = await act(RED, tabletId, "rename", { name: "  Kitchen\u0007 tablet\n " });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.body.device.name, "Kitchen tablet");
  assert.equal(renamed.body.device.id, tabletId);
  assert.equal(storedDevices(storeFile)[0].name, "Kitchen tablet");
  assert.equal((await act(RED, tabletId, "rename", { name: "x".repeat(80) })).body.device.name, "x".repeat(64));
  // An empty name takes the name away.
  const nameless = await act(RED, tabletId, "rename", { name: "   " });
  assert.equal(nameless.statusCode, 200);
  assert.equal("name" in nameless.body.device, false);
  assert.equal("name" in storedDevices(storeFile)[0], false);
  for (const body of [{}, { name: 42 }, { name: ["Tablet"] }, { name: null }]) {
    const refused = await act(RED, phoneId, "rename", body);
    assert.equal(refused.statusCode, 400);
    assert.deepEqual(refused.body, { error: "name must be a string" });
  }
  assert.equal((await actWithoutBody(RED, phoneId, "rename")).statusCode, 400);
  assert.equal(storedDevices(storeFile)[1].name, "Phone");

  const blocked = await act(RED, phoneId, "block");
  assert.equal(blocked.statusCode, 200);
  assert.equal(blocked.body.device.blocked, true);
  assert.equal(storedDevices(storeFile)[1].blocked, true);
  // Twice is the same as once, and the other actions need no body.
  assert.equal((await actWithoutBody(RED, phoneId, "block")).body.device.blocked, true);
  const unblocked = await act(RED, phoneId, "unblock");
  assert.equal(unblocked.body.device.blocked, false);
  assert.equal("blocked" in storedDevices(storeFile)[1], false);

  const removed = await act(RED, phoneId, "remove");
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.removed.id, phoneId);
  assert.equal(removed.body.removed.name, "Phone");
  assert.deepEqual(storedDevices(storeFile).map((entry) => entry.id), [tabletId]);
  // The answers of this route show no more of a device than the list does.
  assert.deepEqual(Object.keys(removed.body.removed).sort(), ["blocked", "createdAt", "endpointHost", "failures", "id", "name", "updatedAt"]);

  const gone = await act(RED, phoneId, "remove");
  assert.equal(gone.statusCode, 404);
  assert.deepEqual(gone.body, { error: "device not found" });
  for (const action of ["rename", "block", "unblock", "remove", "test"]) {
    assert.equal((await act(RED, UNKNOWN_ID, action, { name: "Nobody" })).statusCode, 404, action);
  }
  // An id is 16 hex digits; anything else is not even looked up.
  for (const device of ["../cfg", "FFFFFFFFFFFFFFFF", "ffff", `${tabletId}0`, ""]) {
    const res = await act(RED, device, "block");
    assert.equal(res.statusCode, 404, device);
    assert.deepEqual(res.body, { error: "device not found" });
  }
  // Only the five actions exist, whatever else an object has to offer.
  for (const action of ["destroy", "constructor", "toString", "__proto__", "hasOwnProperty", ""]) {
    const res = await act(RED, tabletId, action);
    assert.equal(res.statusCode, 404, action);
    assert.deepEqual(res.body, { error: "unknown action" });
  }
  assert.equal((await act(RED, tabletId, "block", {}, { config: "missing" })).statusCode, 404);
  assert.deepEqual(storedDevices(storeFile).map((entry) => entry.blocked), [undefined]);
});

test("the device list only takes JSON that a page of this server sent", async () => {
  const { RED, node } = setupDevices();
  const [id] = await addDevices(node, { ...createSubscription(), name: "Tablet" });
  const unchanged = async () => {
    const entry = await node.store.getById(id);
    assert.deepEqual({ name: entry?.name, blocked: entry?.blocked }, { name: "Tablet", blocked: undefined });
  };

  // What a foreign page can send without asking never has the JSON content type.
  for (const contentType of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", undefined]) {
    for (const action of ["remove", "block", "rename", "test"]) {
      const res = await act(RED, id, action, { name: "Changed" }, { headers: { "content-type": contentType } });
      assert.equal(res.statusCode, 415, `${action} ${contentType}`);
      assert.deepEqual(res.body, { error: "content type must be application/json" });
    }
  }
  await unchanged();

  // Node-RED 4.0 does not check where a request to its admin API comes from, so these routes do.
  for (const headers of [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "https://evil.example", host: "nodered.example" },
    { origin: "null", host: "nodered.example" },
  ]) {
    const res = await act(RED, id, "remove", {}, { headers });
    assert.equal(res.statusCode, 403, JSON.stringify(headers));
    assert.deepEqual(res.body, { error: "cross-site request rejected" });
  }
  await unchanged();

  // The body is small, also when the parser of the admin API read it.
  const oversized = await act(RED, id, "rename", { name: "x".repeat(9000) });
  assert.equal(oversized.statusCode, 413);
  assert.deepEqual(oversized.body, { error: "request body too large" });
  assert.equal((await act(RED, id, "block", {}, { headers: { "content-length": "9000" } })).statusCode, 413);
  await unchanged();

  assert.equal((await act(RED, id, "block", {}, { headers: { "sec-fetch-site": "same-origin" } })).statusCode, 200);
  assert.equal((await act(RED, id, "unblock", {}, { headers: { origin: "https://nodered.example", host: "nodered.example" } })).statusCode, 200);
  // The command line sends neither header.
  assert.equal((await act(RED, id, "remove")).statusCode, 200);
  assert.equal(await node.store.count(), 0);
});

test("the routes of the device list ask for permissions of their own", () => {
  const { RED } = setupDevices();
  // "read" lets a read-only user see the list, and only a user who may write can change it.
  assert.equal(RED.httpAdmin.chain("GET", DEVICES_ROUTE)[0].permission, "web-push.read");
  assert.equal(RED.httpAdmin.chain("POST", ACTION_ROUTE)[0].permission, "web-push.write");
  assert.equal(RED.httpAdmin.chain("POST", "/web-push/vapid-keys")[0].permission, "flows.write");
  assert.equal(RED.httpAdmin.chain("GET", DEVICES_ROUTE).length, 2);
  assert.equal(RED.httpAdmin.chain("POST", ACTION_ROUTE).length, 2);

  // With the default settings the editor and the subscribe page share one
  // address space. A proxy rule that opens the default path of the page
  // ("/web-push") must not open the device list along with it.
  for (const route of [DEVICES_ROUTE, ACTION_ROUTE]) {
    assert.equal(route.startsWith("/web-push"), false);
  }

  // Without an HTTP admin API there is nothing to register.
  const headless = createFakeRed();
  delete headless.RED.httpAdmin;
  assert.doesNotThrow(() => registerConfigNode(headless.RED));
});

test("a test notification goes to one device and is noted in the list", async () => {
  const calls = [];
  let answer = () => ({ statusCode: 201 });
  const { RED, node, keys } = setupDevices({
    now: () => new Date(2026, 11, 20, 14, 32, 5),
    clock: clockOf("2026-12-20T10:00:00.000Z", "2026-12-20T10:00:01.000Z", "2026-12-20T13:32:05.000Z", "2026-12-20T13:33:00.000Z"),
    sendPush: async (subscription, payload, options) => {
      calls.push({ subscription, payload: JSON.parse(payload), options });
      return answer();
    },
  });
  const tablet = { ...createSubscription("web.push.apple.com"), name: "Tablet", appUrl: APP_URL };
  const phone = { ...createSubscription(), name: "Phone" };
  const [tabletId, phoneId] = await addDevices(node, tablet, phone);

  const sent = await act(RED, tabletId, "test");
  assert.equal(sent.statusCode, 200);
  assert.deepEqual(sent.body, { ok: true, endpointHost: "web.push.apple.com", statusCode: 201, removed: false });
  assert.equal(calls.length, 1);
  // Only this device gets it, as the same kind of message a flow would send.
  assert.deepEqual(calls[0].subscription, tablet);
  assert.deepEqual(calls[0].payload, {
    web_push: 8030,
    notification: { title: "Node-RED", body: "Test notification (20 Dec 14:32:05)", tag: "web-push-test", navigate: APP_URL, app_badge: "1" },
    app_badge: "1",
  });
  // A test that shows up hours later would only confuse.
  assert.deepEqual(calls[0].options, {
    TTL: 300,
    urgency: "high",
    vapidDetails: { subject: "mailto:admin@example.invalid", ...keys },
    timeout: 15000,
  });
  assert.equal(JSON.stringify(sent.body).includes(keys.privateKey), false);
  let listed = (await listDevices(RED)).body.devices;
  assert.equal(listed[0].lastSuccessAt, "2026-12-20T13:32:05.000Z");
  assert.equal(listed[0].failures, 0);

  // What the push service says when the VAPID key is not the one of the subscription.
  answer = () => { throw Object.assign(new Error("Received unexpected response code"), { statusCode: 403, body: "detail from the push service" }); };
  const refused = await act(RED, phoneId, "test");
  assert.equal(refused.statusCode, 200);
  assert.deepEqual(refused.body, { ok: false, endpointHost: "fcm.googleapis.com", statusCode: 403, error: "push service answered HTTP 403", removed: false });
  listed = (await listDevices(RED)).body.devices;
  assert.deepEqual(
    { failures: listed[1].failures, lastFailureAt: listed[1].lastFailureAt, lastError: listed[1].lastError },
    { failures: 1, lastFailureAt: "2026-12-20T13:33:00.000Z", lastError: "push service answered HTTP 403" },
  );
  assert.deepEqual(node.errors, []);

  // A subscription the push service no longer knows leaves the list, as in the send node.
  answer = () => { throw Object.assign(new Error("gone"), { statusCode: 410 }); };
  const expired = await act(RED, phoneId, "test");
  assert.deepEqual(expired.body, { ok: false, endpointHost: "fcm.googleapis.com", statusCode: 410, error: "push service answered HTTP 410", removed: true });
  assert.deepEqual((await listDevices(RED)).body.devices.map((device) => device.id), [tabletId]);

  // Nothing is sent to a blocked device, not even a test.
  await node.store.setBlocked([tabletId], true);
  const blocked = await act(RED, tabletId, "test");
  assert.equal(blocked.statusCode, 409);
  assert.deepEqual(blocked.body, { error: "device is blocked" });
  assert.equal(calls.length, 3);
});

test("a tap on a test notification leads to the list, and without a list to the click URL of the config node", async () => {
  const targets = [];
  const setupWith = (clickUrl, historySize) => setupDevices({
    configOverrides: { clickUrl, historySize },
    sendPush: async (subscription, payload) => {
      targets.push(JSON.parse(payload).notification.navigate);
      return { statusCode: 201 };
    },
  });
  for (const clickUrl of ["/dashboard?room=1", "https://status.example/", ""]) {
    const { RED, node } = setupWith(clickUrl, 0);
    const [id] = await addDevices(node, { ...createSubscription(), appUrl: APP_URL });
    assert.equal((await act(RED, id, "test")).body.ok, true);
  }
  // A path belongs to the server under which this device opened the page.
  assert.deepEqual(targets, ["https://nodered.example/dashboard?room=1", "https://status.example/", APP_URL]);

  // The click URL waits in the list, also where the page itself asks for the test.
  targets.length = 0;
  const { RED, node } = setupWith("/dashboard", 20);
  const tablet = { ...createSubscription(), appUrl: APP_URL };
  const [id] = await addDevices(node, tablet);
  await act(RED, id, "test");
  await node.sendTestNotification(id, { title: "Page", text: "Test" });
  assert.deepEqual(targets, [APP_URL, APP_URL]);
  assert.deepEqual((await node.messageHistory.list(tablet)).map(({ url }) => url), ["/dashboard", "/dashboard"]);
});

test("a test notification that fails on this machine is explained in the log, without secrets", async () => {
  let failure;
  const { RED, node, keys } = setupDevices({ sendPush: async () => { throw failure; } });
  const tablet = createSubscription();
  const [tabletId] = await addDevices(node, { ...tablet, name: "Tablet" });

  failure = new LocalSendError(
    "push message could not be prepared",
    new Error(`bad input: ${keys.privateKey} ${tablet.keys.auth} ${tablet.keys.p256dh} ${tablet.endpoint}`),
  );
  const local = await act(RED, tabletId, "test");
  assert.equal(local.statusCode, 200);
  assert.deepEqual(local.body, { ok: false, endpointHost: "fcm.googleapis.com", error: "push message could not be prepared", removed: false });
  assert.deepEqual(node.errors, ["test notification failed before sending: bad input: [redacted] [redacted] [redacted] [redacted]"]);

  // A network failure is no fault of this machine's setup and is only shown in the list.
  failure = Object.assign(new Error(`connect ECONNREFUSED ${tablet.endpoint}`), { code: "ECONNREFUSED" });
  const offline = await act(RED, tabletId, "test");
  assert.deepEqual(offline.body, { ok: false, endpointHost: "fcm.googleapis.com", error: "push service not reachable (ECONNREFUSED)", removed: false });
  assert.equal(node.errors.length, 1);
  assert.equal((await node.store.getById(tabletId)).failures, 2);

  // An entry that became unusable, here because the config node no longer names its push service.
  const strict = setupDevices({ sendPush: async () => { throw new Error("must not be called"); } });
  const [strangeId] = await addDevices(strict.node, { ...createSubscription("push.example.net"), name: "Strange" });
  const unusable = await act(strict.RED, strangeId, "test");
  assert.equal(unusable.statusCode, 200);
  assert.deepEqual(unusable.body, { ok: false, endpointHost: "push.example.net", error: "subscription endpoint is not a known push service", removed: false });
  assert.deepEqual(strict.node.errors, ["test notification failed before sending: subscription endpoint is not a known push service (push.example.net)"]);
  assert.equal((await strict.node.store.getById(strangeId)).lastError, "subscription endpoint is not a known push service");
});

test("no test notification is sent with an invalid config", async () => {
  const calls = [];
  const { RED, node } = setupDevices({
    configOverrides: { publicKey: "short" },
    sendPush: async () => { calls.push(1); return { statusCode: 201 }; },
  });
  assert.notDeepEqual(node.problems, []);
  const [id] = await addDevices(node, createSubscription());

  const res = await act(RED, id, "test");
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { error: "web-push config is invalid" });
  assert.equal(calls.length, 0);
  // The list still works, so that devices can be looked at and removed.
  assert.equal((await listDevices(RED)).body.devices.length, 1);
  assert.equal((await act(RED, id, "remove")).statusCode, 200);
});

test("a store that fails is reported by the device list, without its content", async () => {
  const { RED, node, storeFile } = setupDevices();
  const [id] = await addDevices(node, { ...createSubscription(), name: "Tablet" });

  // A file in the place of the store folder: nothing can be written below it.
  fs.rmSync(path.dirname(storeFile), { recursive: true });
  fs.writeFileSync(path.dirname(storeFile), "in the way");
  const res = await act(RED, id, "block");
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: "subscription store could not be changed" });
  assert.equal(node.errors.length, 1);
  assert.match(node.errors[0], /^subscription store: E[A-Z]+: .*mkdir/);

  // A store that cannot be read at all.
  const broken = setupDevices();
  fs.mkdirSync(broken.storeFile, { recursive: true });
  const list = await listDevices(broken.RED);
  assert.equal(list.statusCode, 500);
  assert.deepEqual(list.body, { error: "subscription store could not be read" });
  assert.match(broken.node.errors[0], /^subscription store: EISDIR: /);
});

test("a closing config node writes the delivery times and leaves the list", async () => {
  const { RED, node, storeFile } = setupDevices({ sendPush: async () => ({ statusCode: 201 }) });
  const [id] = await addDevices(node, createSubscription());

  assert.equal((await act(RED, id, "test")).body.ok, true);
  // Delivery times wait for a write of their own, so that frequent sending does not wear out an SD card.
  assert.equal("lastSuccessAt" in storedDevices(storeFile)[0], false);

  await new Promise((resolve) => node.handlers.get("close")(resolve));
  assert.equal(typeof storedDevices(storeFile)[0].lastSuccessAt, "string");
  // The node that takes its place answers from then on.
  assert.equal((await listDevices(RED)).statusCode, 404);
  assert.equal((await act(RED, id, "remove")).statusCode, 404);
  assert.equal(storedDevices(storeFile).length, 1);
});

const historyFile = (storeFile) => storeFile.replace(/\.json$/, ".messages.json");
const close = (node) => new Promise((resolve) => node.handlers.get("close")(resolve));

test("a test notification is kept for the device it went to, once it was accepted", async () => {
  let answer = () => ({ statusCode: 201 });
  const { RED, node, storeFile } = setupDevices({
    configOverrides: { clickUrl: "/dashboard" },
    now: () => new Date(2026, 11, 20, 14, 32, 5),
    sendPush: async () => answer(),
  });
  const [tablet, phone] = [createSubscription(), createSubscription()];
  const [tabletId, phoneId] = await addDevices(node, tablet, phone);
  await act(RED, tabletId, "test");
  answer = () => { throw Object.assign(new Error("no"), { statusCode: 403 }); };
  await act(RED, phoneId, "test");

  const [kept, ...more] = await node.messageHistory.list(tablet);
  assert.deepEqual(more, []);
  assert.deepEqual(kept, { id: kept.id, at: new Date(2026, 11, 20, 14, 32, 5).toISOString(), title: "Node-RED", body: "Test notification (20 Dec 14:32:05)", url: "/dashboard" });
  assert.deepEqual(await node.messageHistory.list(phone), []);

  // The node that takes over finds it in its file.
  assert.equal(fs.existsSync(historyFile(storeFile)), false);
  await close(node);
  assert.equal(JSON.parse(fs.readFileSync(historyFile(storeFile), "utf8")).messages.length, 1);
});

test("a test notification brings the number of unread messages, unless the page of the device asked for it", async () => {
  const badges = [];
  let answer = () => ({ statusCode: 201 });
  const sendPush = async (subscription, payload) => {
    badges.push(JSON.parse(payload).app_badge);
    return answer();
  };
  const { RED, node } = setupDevices({ sendPush });
  const tablet = createSubscription();
  const [tabletId] = await addDevices(node, tablet);
  await act(RED, tabletId, "test");
  answer = () => { throw Object.assign(new Error("no"), { statusCode: 403 }); };
  await act(RED, tabletId, "test");
  answer = () => ({ statusCode: 201 });
  // The one that failed counts no more.
  await act(RED, tabletId, "test");
  await node.sendTestNotification(tabletId, { title: "Page", text: "Test" });
  assert.deepEqual(badges, ["1", "2", "2", undefined]);
  // It is in the list all the same, and the page that shows it looks at it.
  assert.equal((await node.messageHistory.list(tablet)).length, 3);

  // Without a list there is nothing that could be unread.
  badges.length = 0;
  const silent = setupDevices({ sendPush, configOverrides: { historySize: 0 } });
  const [silentId] = await addDevices(silent.node, createSubscription());
  await act(silent.RED, silentId, "test");
  assert.equal((await silent.node.sendTestNotification(silentId, { title: "Page", text: "Test" })).ok, true);
  assert.deepEqual(badges, [undefined, undefined]);

  // Nor for a device that is not in the store, or while the store cannot be read.
  const message = node.messageHistory.begin({ title: "Lost" }, new Date());
  assert.equal(await node.listFor(message, "https://fcm.googleapis.com/fcm/send/unknown"), undefined);
  node.store.get = async () => { throw new Error("broken"); };
  assert.equal(await node.listFor(message, tablet.endpoint), undefined);
});

test("the list of a device is on the page that the store has for it", async () => {
  const { node } = setupDevices();
  const [tablet, old] = [{ ...createSubscription(), appUrl: APP_URL }, createSubscription()];
  await addDevices(node, tablet, old);
  const message = node.messageHistory.begin({ title: "One" }, new Date());
  assert.deepEqual(await node.listFor(message, tablet.endpoint), { url: APP_URL, badge: 1 });
  // Subscribed by a version that did not note the page yet.
  assert.deepEqual(await node.listFor(message, old.endpoint), { url: undefined, badge: 1 });
  // A message with a number of its own is in the list like any other.
  const withNumber = node.messageHistory.begin({ title: "Two", app_badge: "5" }, new Date());
  assert.deepEqual(await node.listFor(withNumber, tablet.endpoint), { url: APP_URL, badge: undefined });
});

test("a device that is removed or comes with new keys has no messages any more", async () => {
  const { RED, node } = setupDevices({ sendPush: async () => ({ statusCode: 201 }) });
  const [tablet, phone] = [createSubscription(), createSubscription()];
  const [tabletId, phoneId] = await addDevices(node, tablet, phone);
  await act(RED, tabletId, "test");
  await act(RED, phoneId, "test");
  assert.equal(node.messageHistory.messages.length, 2);

  await act(RED, tabletId, "remove");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await node.messageHistory.list(tablet), []);
  assert.equal((await node.messageHistory.list(phone)).length, 1);

  // The keys belong to the browser. Whoever comes with others, but the same
  // address, is not shown what was sent to the ones before.
  const renewed = { endpoint: phone.endpoint, keys: createSubscription().keys };
  await node.store.upsertEntry(renewed);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await node.messageHistory.list(renewed), []);
  assert.equal(node.messageHistory.messages.length, 0);
});

test("the history can be made shorter or switched off", async () => {
  const sendPush = async () => ({ statusCode: 201 });
  const { RED, node, storeFile } = setupDevices({ configOverrides: { historySize: "2" }, sendPush });
  const tablet = createSubscription();
  const [id] = await addDevices(node, tablet);
  for (let count = 0; count < 3; count += 1) {
    await act(RED, id, "test");
  }
  assert.equal((await node.messageHistory.list(tablet)).length, 2);

  // What an earlier start has left on the disk goes as well.
  const userDir = path.dirname(path.dirname(storeFile));
  await close(node);
  assert.equal(fs.existsSync(historyFile(storeFile)), true);
  const { RED: again, registeredTypes } = createFakeRed({ settings: { userDir } });
  registerConfigNode(again, { sendPush });
  const off = new (registeredTypes.get("web-push config"))({ id: "cfg", subject: "mailto:admin@example.invalid", historySize: "0" });
  await close(off);
  assert.equal(fs.existsSync(historyFile(storeFile)), false);
  assert.equal(storedDevices(storeFile).length, 1);

  const silent = setupDevices({ configOverrides: { historySize: 0 }, sendPush });
  const [silentId] = await addDevices(silent.node, tablet);
  assert.equal((await act(silent.RED, silentId, "test")).body.ok, true);
  assert.deepEqual(await silent.node.messageHistory.list(tablet), []);
  await close(silent.node);
  assert.equal(fs.existsSync(historyFile(silent.storeFile)), false);

  // A value the editor would have marked as wrong counts as not set.
  assert.equal(setupDevices({ configOverrides: { historySize: "many" } }).node.messageHistory.size, 20);
});

test("a message counts as sent, whether it can be kept or not", async () => {
  const { RED, node, storeFile } = setupDevices({ sendPush: async () => ({ statusCode: 201 }) });
  // A folder in the place of the file: it can be neither read nor written.
  fs.mkdirSync(historyFile(storeFile), { recursive: true });
  const [id] = await addDevices(node, createSubscription());
  assert.equal((await act(RED, id, "test")).body.ok, true);
  assert.equal(node.warnings.length, 1);
  assert.match(node.warnings[0], /^message history could not be read, it starts empty: EISDIR: /);
  await close(node);
  assert.match(node.warnings[1], /^message history could not be written: E[A-Z]+: /);

  // Without the entry of the device there is nobody to keep it for.
  const { node: other } = setupDevices();
  const message = other.messageHistory.begin({ title: "Lost" }, new Date());
  await other.keepMessage(message, "https://fcm.googleapis.com/fcm/send/unknown");
  other.store.get = async () => { throw new Error("store cannot be read"); };
  await other.keepMessage(message, "https://fcm.googleapis.com/fcm/send/unknown");
  assert.deepEqual(other.messageHistory.messages, []);
});
