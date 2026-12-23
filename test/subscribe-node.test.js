"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const registerConfigNode = require("../nodes/web-push-config");
const registerSubscribeNode = require("../nodes/web-push-subscribe");
const {
  createFakeRed,
  createFakeResponse,
  createJsonRequest,
  createStreamRequest,
} = require("./helpers/fake-red");
const { createSubscription, createVapidKeys } = require("./helpers/fixtures");

const CODE = "k7q2-m9xf-3rtp";
const ID = /^[0-9a-f]{16}$/;
const ROUTES = [
  ["GET", "/push/"],
  ["GET", "/push/app.js"],
  ["GET", "/push/sw.js"],
  ["GET", "/push/manifest.webmanifest"],
  ["GET", "/push/icon.svg"],
  ["GET", "/push/icon-192.png"],
  ["GET", "/push/icon-512.png"],
  ["GET", "/push/icon-maskable-512.png"],
  ["POST", "/push/subscribe"],
  ["POST", "/push/unsubscribe"],
  ["POST", "/push/messages"],
  ["POST", "/push/delete-message"],
  ["POST", "/push/rename"],
  ["POST", "/push/test"],
];

/**
 * `prepare(userDir)` runs before the nodes start, for example to place a
 * store file. `sendPush` stands in for the push services and `date` for the
 * clock of the config node; `now` is the clock of the limits, in milliseconds.
 */
function setup({ subscribeConfig = {}, configOverrides = {}, maxSubscriptions, settings = {}, prepare, sendPush, date, now } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-user-"));
  prepare?.(userDir);
  const nodes = {};
  const { RED, registeredTypes, typeOptions } = createFakeRed({ nodes, settings: { userDir, ...settings } });
  registerConfigNode(RED, { sendPush, now: date });
  registerSubscribeNode(RED, { now });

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
  const addPage = (config) => new SubscribeNode({ config: "cfg-1", path: "/push", ...config });
  const node = addPage({ id: "sub-1", title: "Haus <Alarm>", language: "de", ...subscribeConfig });
  return { RED, node, configNode: nodes["cfg-1"], keys, userDir, typeOptions, addPage };
}

async function call(handler, req) {
  const res = createFakeResponse();
  await handler(req, res);
  return res;
}

/** Posts an already parsed JSON body to one of the POST routes. */
function post(RED, route, body, headers) {
  return call(RED.httpNode.find("POST", `/push/${route}`), createJsonRequest(body, headers));
}

function subscribe(RED, extra = {}, headers) {
  return post(RED, "subscribe", { subscription: createSubscription(), ...extra }, headers);
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Waits until the node has shown the state of its store after a start or a request. */
async function storeSettled(configNode) {
  await configNode.store.count().catch(() => undefined);
  await settle();
}

const storeFile = (userDir) => path.join(userDir, "web-push", "cfg-1.json");
const close = (node) => new Promise((resolve) => node.handlers.get("close")(resolve));

/** What Node-RED tells everyone after a deploy. Then the pages look at their paths. */
async function deployed(RED, configNode) {
  RED.events.emit("flows:started");
  await storeSettled(configNode);
}

test("serves the web app with the public key and escaped title", async () => {
  const { RED, keys } = setup();
  const index = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/root/push/" });
  assert.match(index.headers["Content-Type"], /text\/html/);
  // Nothing from other hosts, no inline script. Images may be data URLs,
  // because the home screen icon for iOS is part of the page.
  assert.equal(
    index.headers["Content-Security-Policy"],
    "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  assert.match(index.body, /<title>Haus &lt;Alarm&gt;<\/title>/);
  assert.ok(index.body.includes(keys.publicKey));
  assert.match(index.body, /Benachrichtigungen aktivieren/);
  assert.equal(index.body.includes(keys.privateKey), false);
  // Behind httpNodeAuth or a login proxy the manifest is only fetched with credentials.
  assert.match(index.body, /<link rel="manifest" href="manifest\.webmanifest" crossorigin="use-credentials">/);
  assert.match(index.body, /"codeRequired":false/);

  const sw = await call(RED.httpNode.find("GET", "/push/sw.js"), {});
  assert.match(sw.headers["Content-Type"], /javascript/);
  assert.ok(sw.body.includes(keys.publicKey));
  assert.doesNotThrow(() => new Function(sw.body));

  const manifest = JSON.parse((await call(RED.httpNode.find("GET", "/push/manifest.webmanifest"), {})).body);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.name, "Haus <Alarm>");

  const redirect = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/root/push?x=1" });
  assert.equal(redirect.redirectedTo, "/root/push/");
});

test("serves the icons", async () => {
  const { RED } = setup();
  const iconFile = (file, encoding) => fs.readFileSync(path.join(__dirname, "..", "lib", "icons", file), encoding);

  const svg = await call(RED.httpNode.find("GET", "/push/icon.svg"), {});
  assert.equal(svg.headers["Content-Type"], "image/svg+xml");
  assert.equal(svg.body, iconFile("icon.svg", "utf8"));

  for (const file of ["icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
    const res = await call(RED.httpNode.find("GET", `/push/${file}`), {});
    assert.equal(res.headers["Content-Type"], "image/png", file);
    assert.equal(res.headers["X-Content-Type-Options"], "nosniff", file);
    assert.equal(res.headers["Cache-Control"], "no-cache", file);
    assert.ok(Buffer.isBuffer(res.body) && res.body.equals(iconFile(file)), file);
  }

  // Every icon the manifest and the page name by address is one of the routes.
  const manifest = JSON.parse((await call(RED.httpNode.find("GET", "/push/manifest.webmanifest"), {})).body);
  assert.equal(manifest.icons.length, 3);
  for (const { src } of manifest.icons) {
    assert.equal(typeof RED.httpNode.find("GET", `/push/${src}`), "function", src);
  }
  const index = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/push/" });
  assert.match(index.body, /<link rel="icon" href="icon\.svg" type="image\/svg\+xml">/);
  // The icon for the iOS home screen is no address but part of the page.
  assert.match(index.body, /<link rel="apple-touch-icon" sizes="180x180" href="data:image\/png;base64,[A-Za-z0-9+/=]+">/);
});

test("the manifest names the home screen app by the full app title", async () => {
  const manifestFor = async (title) => {
    const { RED } = setup({ subscribeConfig: { title } });
    const response = await call(RED.httpNode.find("GET", "/push/manifest.webmanifest"), {});
    assert.match(response.headers["Content-Type"], /application\/manifest\+json/);
    return JSON.parse(response.body);
  };

  // iOS suggests short_name as the name on the home screen, so it must not
  // be a cut version of the title: 12 characters of this one end mid-word.
  const long = "Workshop & Garden Alerts";
  const manifest = await manifestFor(long);
  assert.equal(manifest.name, long);
  assert.equal(manifest.short_name, long);

  const veryLong = "Status of the heating, the garden and the workshop at home";
  assert.equal((await manifestFor(veryLong)).short_name, veryLong);

  // Surrounding white space is dropped, and an empty title falls back to the default.
  assert.equal((await manifestFor("  Workshop Alerts  ")).short_name, "Workshop Alerts");
  const fallback = await manifestFor("   ");
  assert.equal(fallback.name, "Node-RED");
  assert.equal(fallback.short_name, "Node-RED");
});

test("stores a subscription posted by the app and emits an event", async () => {
  const { RED, node, configNode, userDir } = setup();
  const subscription = createSubscription("web.push.apple.com");
  const body = JSON.stringify({ subscription: { ...subscription, expirationTime: null }, name: "iPhone", appUrl: "https://nodered.example/push/" });

  const res = await call(RED.httpNode.find("POST", "/push/subscribe"), createStreamRequest(body));
  assert.equal(res.statusCode, 201);
  // The page learns under which name the device is listed.
  assert.deepEqual(res.body, { ok: true, name: "iPhone" });
  assert.equal(node.sent[0].topic, "subscribed");

  const stored = await configNode.store.list();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].appUrl, "https://nodered.example/push/");
  assert.match(stored[0].id, ID);
  assert.ok(fs.existsSync(path.join(userDir, "web-push", "cfg-1.json")));
  // The id is the one the device list and the devices node show.
  assert.deepEqual(node.sent[0].payload, { name: "iPhone", endpointHost: "web.push.apple.com", id: stored[0].id });

  const again = await post(RED, "subscribe", JSON.parse(body));
  assert.equal(again.statusCode, 200);
  assert.deepEqual(again.body, { ok: true, name: "iPhone" });
  assert.equal(node.sent[1].topic, "updated");
  assert.deepEqual(node.sent[1].payload, node.sent[0].payload);

  const removed = await post(RED, "unsubscribe", { endpoint: subscription.endpoint });
  assert.equal(removed.statusCode, 200);
  assert.equal(node.sent[2].topic, "unsubscribed");
  assert.equal(await configNode.store.count(), 0);
});

test("a refresh keeps the device name, and the event carries it", async () => {
  const { RED, node, configNode } = setup();
  const subscription = createSubscription();
  const appUrl = "https://nodered.example/push/";
  assert.equal((await post(RED, "subscribe", { subscription, name: "Tablet", appUrl })).statusCode, 201);

  // What the page sends on every later visit: no name. The answer has the stored one.
  const visit = await post(RED, "subscribe", { subscription, appUrl });
  assert.equal(visit.statusCode, 200);
  assert.deepEqual(visit.body, { ok: true, name: "Tablet" });
  const { id } = node.sent[0].payload;
  assert.match(id, ID);
  assert.equal(node.sent[1].topic, "updated");
  assert.deepEqual(node.sent[1].payload, { name: "Tablet", endpointHost: "fcm.googleapis.com", id });
  assert.deepEqual(node.sent[1].subscription, { ...subscription, name: "Tablet", appUrl });
  assert.equal((await configNode.store.get(subscription.endpoint)).name, "Tablet");

  // What the service worker sends when the browser renews the subscription.
  const renewed = createSubscription("web.push.apple.com");
  assert.equal((await post(RED, "subscribe", { subscription: renewed, replaces: subscription.endpoint })).statusCode, 200);
  // The device stays the same one: its id does not change with the subscription.
  assert.deepEqual(node.sent[2].payload, { name: "Tablet", endpointHost: "web.push.apple.com", id });
  assert.deepEqual(node.sent[2].subscription, { ...renewed, name: "Tablet", appUrl });
  assert.deepEqual(
    (await configNode.store.list()).map(({ endpoint, name }) => ({ endpoint, name })),
    [{ endpoint: renewed.endpoint, name: "Tablet" }],
  );

  // A name that the request brings replaces the stored one; an empty one does not.
  assert.equal((await post(RED, "subscribe", { subscription: renewed, name: "Kitchen" })).statusCode, 200);
  assert.equal(node.sent[3].payload.name, "Kitchen");
  assert.equal((await post(RED, "subscribe", { subscription: renewed, name: "   " })).statusCode, 200);
  assert.equal(node.sent[4].payload.name, "Kitchen");
  assert.equal((await configNode.store.get(renewed.endpoint)).name, "Kitchen");

  // A device without a name stays without one.
  const nameless = createSubscription();
  assert.deepEqual((await post(RED, "subscribe", { subscription: nameless })).body, { ok: true });
  assert.deepEqual((await post(RED, "subscribe", { subscription: nameless })).body, { ok: true });
  assert.deepEqual(node.sent[6].payload, { name: undefined, endpointHost: "fcm.googleapis.com", id: node.sent[5].payload.id });
  assert.notEqual(node.sent[6].payload.id, id);
  assert.deepEqual(node.sent[6].subscription, nameless);
});

test("events tell a flow with a list of its own which entry they are about", async () => {
  const { RED, node, configNode } = setup();
  const subscription = createSubscription();
  const appUrl = "https://nodered.example/push/";

  await post(RED, "subscribe", { subscription, name: "Tablet", appUrl });
  await post(RED, "subscribe", { subscription });
  const [added, refreshed] = node.sent;
  assert.deepEqual(Object.keys(added).sort(), ["payload", "subscription", "topic"]);
  assert.deepEqual(Object.keys(refreshed).sort(), ["payload", "subscription", "topic"]);

  // A renewed subscription names the endpoint it takes the place of.
  const renewed = createSubscription("web.push.apple.com");
  await post(RED, "subscribe", { subscription: renewed, replaces: subscription.endpoint });
  assert.equal(node.sent[2].topic, "updated");
  assert.equal(node.sent[2].replaces, subscription.endpoint);
  assert.equal(node.sent[2].subscription.endpoint, renewed.endpoint);

  // Sent a second time, there is nothing left to replace.
  await post(RED, "subscribe", { subscription: renewed, replaces: subscription.endpoint });
  assert.equal(node.sent[3].topic, "updated");
  assert.equal("replaces" in node.sent[3], false);
  // The same holds for what a request only claims: this endpoint was never stored.
  const stranger = createSubscription();
  await post(RED, "subscribe", { subscription: stranger, replaces: "https://fcm.googleapis.com/fcm/send/unknown" });
  assert.equal(node.sent[4].topic, "subscribed");
  assert.equal("replaces" in node.sent[4], false);
  await post(RED, "subscribe", { subscription: stranger, replaces: stranger.endpoint });
  assert.equal("replaces" in node.sent[5], false);
  await post(RED, "subscribe", { subscription: stranger, replaces: 42 });
  assert.equal("replaces" in node.sent[6], false);

  // A device that left is named the same way, with the subscription to drop.
  const { id } = await configNode.store.get(renewed.endpoint);
  assert.equal((await post(RED, "unsubscribe", { endpoint: renewed.endpoint })).statusCode, 200);
  assert.deepEqual(node.sent[7], {
    topic: "unsubscribed",
    payload: { name: "Tablet", endpointHost: "web.push.apple.com", id },
    subscription: { ...renewed, name: "Tablet", appUrl },
  });

  // Nothing left: no event, and still no error for the page.
  const gone = await post(RED, "unsubscribe", { endpoint: renewed.endpoint });
  assert.equal(gone.statusCode, 200);
  assert.deepEqual(gone.body, { ok: true });
  assert.equal(node.sent.length, 8);

  // Events never carry what only this side knows about a device.
  await configNode.store.recordDeliveries([{ endpoint: stranger.endpoint, ok: false, error: "push service answered HTTP 403" }]);
  await post(RED, "subscribe", { subscription: stranger });
  assert.deepEqual(node.sent[8].subscription, stranger);
});

test("a blocked device is turned away, whatever it tries", async () => {
  const { RED, node, configNode } = setup({ subscribeConfig: { credentials: { code: CODE } } });
  const subscription = createSubscription();
  const neighbour = createSubscription();
  assert.equal((await post(RED, "subscribe", { subscription, name: "Guest", code: CODE })).statusCode, 201);
  assert.equal((await post(RED, "subscribe", { subscription: neighbour, name: "Kitchen", code: CODE })).statusCode, 201);
  const { id } = node.sent[0].payload;
  const events = node.sent.length;

  await configNode.store.setBlocked([id], true);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed, 1 blocked, code required" });

  // The page of the device on its next visit. It needs no code to learn that it is blocked.
  const refresh = await post(RED, "subscribe", { subscription, name: "Kitchen" });
  assert.equal(refresh.statusCode, 403);
  assert.deepEqual(refresh.body, { error: "device is blocked", reason: "blocked" });
  let entry = await configNode.store.get(subscription.endpoint);
  assert.equal(entry.blocked, true);
  // It cannot take the name of another device either.
  assert.equal(entry.name, "Guest");

  // A new subscription of the same browser takes the block along.
  const renewed = createSubscription();
  const replaced = await post(RED, "subscribe", { subscription: renewed, replaces: subscription.endpoint, code: CODE });
  assert.equal(replaced.statusCode, 403);
  assert.equal(replaced.body.reason, "blocked");
  assert.equal(await configNode.store.has(subscription.endpoint), false);
  entry = await configNode.store.get(renewed.endpoint);
  assert.deepEqual({ id: entry.id, blocked: entry.blocked, name: entry.name }, { id, blocked: true, name: "Guest" });

  // Unsubscribing leaves the entry, otherwise subscribing again would lift the block.
  const left = await post(RED, "unsubscribe", { endpoint: renewed.endpoint });
  assert.equal(left.statusCode, 200);
  assert.deepEqual(left.body, { ok: true });
  assert.equal((await configNode.store.get(renewed.endpoint)).blocked, true);

  // No flow hears of any of this.
  assert.equal(node.sent.length, events);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed, 1 blocked, code required" });
  assert.deepEqual(node.errors, []);
  assert.deepEqual(node.warnings, []);

  // Unblocked, the device is back with its next visit.
  await configNode.store.setBlocked([id], false);
  const back = await post(RED, "subscribe", { subscription: renewed, name: "Guest phone" });
  assert.equal(back.statusCode, 200);
  assert.equal(node.sent.length, events + 1);
  assert.deepEqual(node.sent.at(-1).payload, { name: "Guest phone", endpointHost: "fcm.googleapis.com", id });
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "2 subscribed, code required" });
});

test("a blocked device keeps its place in the store", async () => {
  const { RED, node, configNode } = setup({ maxSubscriptions: "1" });
  const subscription = createSubscription();
  assert.equal((await post(RED, "subscribe", { subscription })).statusCode, 201);
  await configNode.store.setBlocked([node.sent[0].payload.id], true);

  // Otherwise the device could come back as a new one as soon as it is blocked.
  assert.equal((await subscribe(RED)).statusCode, 507);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed, 1 blocked" });
});

test("the status follows what the device list and other nodes do to the store", async () => {
  const { RED, node, configNode } = setup();
  await storeSettled(configNode);
  const atStart = node.statusCalls.length;
  await subscribe(RED, { name: "Tablet" });
  await subscribe(RED, { name: "Phone" });
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "2 subscribed" });
  // One request, one status.
  assert.equal(node.statusCalls.length, atStart + 2);
  const [tablet, phone] = node.sent.map((message) => message.payload.id);

  await configNode.store.setBlocked([tablet], true);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed, 1 blocked" });
  await configNode.store.removeByIds([phone]);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed, 1 blocked" });
  // A new name changes no count, but it is a change of the store like the others.
  const before = node.statusCalls.length;
  await configNode.store.rename(tablet, "Old tablet");
  await storeSettled(configNode);
  assert.equal(node.statusCalls.length, before + 1);

  // Delivery times are no news for the status.
  const [{ endpoint }] = await configNode.store.list();
  await configNode.store.recordDeliveries([{ endpoint, ok: true }]);
  await storeSettled(configNode);
  assert.equal(node.statusCalls.length, before + 1);

  // A closed node stays silent: its successor shows the status from then on.
  let asked = 0;
  const counts = configNode.store.counts.bind(configNode.store);
  configNode.store.counts = () => { asked += 1; return counts(); };
  await new Promise((resolve) => node.handlers.get("close")(resolve));
  await configNode.store.removeByIds([tablet]);
  await storeSettled(configNode);
  assert.equal(node.statusCalls.length, before + 1);
  assert.equal(node.sent.length, 2);
  // It does not even ask the store any more.
  assert.equal(asked, 0);
});

test("what is still under way when the node closes leaves the status alone", async () => {
  const { RED, node, configNode } = setup();
  await storeSettled(configNode);
  const before = node.statusCalls.length;

  // The store answers the question for its counts only after the node was closed.
  const counts = configNode.store.counts.bind(configNode.store);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  configNode.store.counts = async () => { await held; return counts(); };
  assert.equal((await subscribe(RED)).statusCode, 201);
  await new Promise((resolve) => node.handlers.get("close")(resolve));
  release();
  await storeSettled(configNode);
  // The node that took its place shows the status from now on.
  assert.equal(node.statusCalls.length, before);
});

test("a store that cannot be read is reported once and works again when the cause is gone", async () => {
  // A folder in the place of the store file.
  const { RED, node, configNode, userDir } = setup({ prepare: (dir) => fs.mkdirSync(storeFile(dir), { recursive: true }) });
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "store error" });
  assert.equal(node.errors.length, 1);
  assert.match(node.errors[0], /^subscription store: EISDIR: /);

  // Every request fails the same way; the log names the cause only once.
  const subscription = createSubscription();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const refused = await post(RED, "subscribe", { subscription });
    assert.equal(refused.statusCode, 500);
    assert.deepEqual(refused.body, { error: "subscription could not be stored" });
  }
  const failedUnsubscribe = await post(RED, "unsubscribe", { endpoint: subscription.endpoint });
  assert.equal(failedUnsubscribe.statusCode, 500);
  assert.deepEqual(failedUnsubscribe.body, { error: "unsubscribe failed" });
  assert.equal(node.errors.length, 1);
  assert.equal(node.sent.length, 0);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "store error" });

  // No restart and no deploy is needed once the cause is gone. A request
  // that changes nothing brings the status back as well.
  fs.rmdirSync(storeFile(userDir));
  assert.equal((await post(RED, "unsubscribe", { endpoint: subscription.endpoint })).statusCode, 200);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed" });
  assert.equal(node.sent.length, 0);
  assert.equal((await post(RED, "subscribe", { subscription })).statusCode, 201);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed" });
  assert.equal(node.errors.length, 1);
});

test("a store that cannot be written is reported, and again after it worked in between", async () => {
  const { RED, node, configNode, userDir } = setup();
  await storeSettled(configNode);
  const folder = path.dirname(storeFile(userDir));

  // A file in the place of the store folder: nothing can be written below it.
  fs.writeFileSync(folder, "in the way");
  const first = createSubscription();
  assert.equal((await post(RED, "subscribe", { subscription: first })).statusCode, 500);
  assert.equal((await post(RED, "subscribe", { subscription: first })).statusCode, 500);
  assert.equal(node.errors.length, 1);
  assert.match(node.errors[0], /^subscription store: E[A-Z]+: .*mkdir/);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "store error" });

  fs.rmSync(folder);
  // The store kept the entry of the failed attempts in memory, so this one counts as a refresh.
  assert.equal((await post(RED, "subscribe", { subscription: first })).statusCode, 200);
  await storeSettled(configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed" });
  assert.equal(JSON.parse(fs.readFileSync(storeFile(userDir), "utf8")).subscriptions.length, 1);

  // The same cause after a working phase is news again.
  fs.rmSync(folder, { recursive: true });
  fs.writeFileSync(folder, "in the way");
  assert.equal((await post(RED, "subscribe", { subscription: createSubscription() })).statusCode, 500);
  assert.equal(node.errors.length, 2);
  assert.equal(node.errors[1], node.errors[0]);
});

test("a store file that is no store is set aside, and devices can subscribe again", async () => {
  const content = '{"version":1,"subscriptions":[{"endpoint":"https://fcm.googleapis.com/fcm/send/cut-off';
  const { RED, node, configNode, userDir } = setup({
    prepare(dir) {
      fs.mkdirSync(path.dirname(storeFile(dir)), { recursive: true });
      fs.writeFileSync(storeFile(dir), content);
    },
  });
  await storeSettled(configNode);

  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed" });
  assert.deepEqual(node.errors, []);
  assert.equal(configNode.warnings.length, 1);
  assert.match(configNode.warnings[0], /^subscription store cfg-1\.json was not readable as a store and was moved to cfg-1\.json\.broken-\d{8}T\d{9}Z; /);
  assert.equal(configNode.warnings[0].includes("cut-off"), false);

  const [aside] = fs.readdirSync(path.dirname(storeFile(userDir)));
  assert.match(aside, /^cfg-1\.json\.broken-\d{8}T\d{9}Z$/);
  assert.equal(fs.readFileSync(path.join(path.dirname(storeFile(userDir)), aside), "utf8"), content);

  assert.equal((await subscribe(RED)).statusCode, 201);
  assert.equal(JSON.parse(fs.readFileSync(storeFile(userDir), "utf8")).subscriptions.length, 1);
});

test("rejects invalid, oversized and unknown-host subscriptions", async () => {
  const { RED, configNode } = setup({ maxSubscriptions: "1" });
  const handler = RED.httpNode.find("POST", "/push/subscribe");

  assert.equal((await call(handler, createStreamRequest("{not json"))).statusCode, 400);
  const oversized = await call(handler, createStreamRequest("x".repeat(9000)));
  assert.equal(oversized.statusCode, 413);
  assert.deepEqual(oversized.body, { error: "request body too large" });
  const internal = await subscribe(RED, { subscription: createSubscription("10.0.0.1") });
  assert.equal(internal.statusCode, 400);
  assert.equal(internal.body.error, "subscription endpoint is not a known push service");

  assert.equal((await subscribe(RED)).statusCode, 201);
  const full = await subscribe(RED);
  assert.equal(full.statusCode, 507);
  assert.equal(await configNode.store.count(), 1);
});

test("the body limit also holds when an upstream parser read the body", async () => {
  const { RED, configNode } = setup();
  const subscription = createSubscription();

  // The Node-RED editor API parses JSON bodies of up to 5 MB before these routes run.
  const declared = await post(RED, "subscribe", { subscription }, { "content-length": "9000" });
  assert.equal(declared.statusCode, 413);
  const chunked = await post(RED, "subscribe", { subscription, padding: "x".repeat(9000) });
  assert.equal(chunked.statusCode, 413);
  assert.equal(await configNode.store.count(), 0);

  assert.equal((await post(RED, "subscribe", { subscription }, { "content-length": "400" })).statusCode, 201);
});

test("only takes JSON that the page itself sent", async () => {
  const { RED, configNode } = setup();

  // HTML forms and other requests that a foreign page can send without a
  // CORS preflight never have the JSON content type.
  for (const contentType of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonx", undefined]) {
    const res = await subscribe(RED, {}, { "content-type": contentType });
    assert.equal(res.statusCode, 415, String(contentType));
    assert.deepEqual(res.body, { error: "content type must be application/json" });
  }
  assert.equal((await subscribe(RED, {}, { "content-type": "Application/JSON; charset=utf-8" })).statusCode, 201);

  // Current browsers state where a request comes from.
  for (const site of ["cross-site", "same-site", "none"]) {
    const res = await subscribe(RED, {}, { "sec-fetch-site": site, origin: "https://nodered.example", host: "nodered.example" });
    assert.equal(res.statusCode, 403, site);
    assert.deepEqual(res.body, { error: "cross-site request rejected" });
  }
  // Behind a proxy that rewrites the Host header, Sec-Fetch-Site still decides.
  assert.equal((await subscribe(RED, {}, { "sec-fetch-site": "same-origin", origin: "https://nodered.example", host: "127.0.0.1:1880" })).statusCode, 201);

  // Older browsers: the Origin header has to name a host of this request.
  assert.equal((await subscribe(RED, {}, { origin: "https://evil.example", host: "nodered.example" })).statusCode, 403);
  assert.equal((await subscribe(RED, {}, { origin: "null", host: "nodered.example" })).statusCode, 403);
  assert.equal((await subscribe(RED, {}, { origin: "https://nodered.example", host: "nodered.example" })).statusCode, 201);
  assert.equal((await subscribe(RED, {}, { origin: "https://nodered.example:8443", host: "NodeRED.example:8443" })).statusCode, 201);
  assert.equal((await subscribe(RED, {}, { origin: "https://nodered.example", host: "127.0.0.1:1880", "x-forwarded-host": "other.example, nodered.example" })).statusCode, 201);
  assert.equal((await subscribe(RED, {}, { origin: "https://nodered.example", host: "127.0.0.1:1880", forwarded: 'for=192.0.2.1;host="nodered.example";proto=https' })).statusCode, 201);
  // Scripts and command line tools send neither header.
  assert.equal((await subscribe(RED)).statusCode, 201);
  assert.equal(await configNode.store.count(), 7);

  const [{ endpoint }] = await configNode.store.list();
  assert.equal((await post(RED, "unsubscribe", { endpoint }, { "content-type": "text/plain" })).statusCode, 415);
  assert.equal((await post(RED, "unsubscribe", { endpoint }, { "sec-fetch-site": "cross-site" })).statusCode, 403);
  assert.equal(await configNode.store.count(), 7);
  assert.equal((await post(RED, "unsubscribe", { endpoint }, { "sec-fetch-site": "same-origin" })).statusCode, 200);
  assert.equal(await configNode.store.count(), 6);
});

test("new devices need the registration code, known devices do not", async () => {
  const { RED, node, configNode } = setup({ subscribeConfig: { credentials: { code: ` ${CODE} ` } } });
  const index = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/push/" });
  assert.match(index.body, /"codeRequired":true/);
  assert.match(index.body, /Anmeldecode/);

  const subscription = createSubscription();
  const missing = await post(RED, "subscribe", { subscription });
  assert.equal(missing.statusCode, 403);
  assert.deepEqual(missing.body, { error: "registration code required", reason: "code-required" });
  assert.equal((await post(RED, "subscribe", { subscription, code: "   " })).body.reason, "code-required");

  const wrong = await post(RED, "subscribe", { subscription, code: "k7q2-m9xf-3rtq" });
  assert.equal(wrong.statusCode, 403);
  assert.deepEqual(wrong.body, { error: "registration code is not correct", reason: "code-invalid" });
  assert.equal((await post(RED, "subscribe", { subscription, code: 12345678 })).body.reason, "code-required");
  assert.equal(await configNode.store.count(), 0);

  const added = await post(RED, "subscribe", { subscription, name: "Tablet", code: `${CODE}\n` });
  assert.equal(added.statusCode, 201);
  assert.equal(node.sent.length, 1);
  assert.equal(node.sent[0].topic, "subscribed");

  // The page refreshes its entry on every visit, and the service worker
  // replaces it when the browser renews the subscription: both without code.
  assert.equal((await post(RED, "subscribe", { subscription })).statusCode, 200);
  const renewed = createSubscription();
  assert.equal((await post(RED, "subscribe", { subscription: renewed, replaces: subscription.endpoint })).statusCode, 200);
  assert.deepEqual((await configNode.store.list()).map((entry) => entry.endpoint), [renewed.endpoint]);
  // A replacement only counts for an entry the store really has.
  const stranger = await post(RED, "subscribe", { subscription: createSubscription(), replaces: "https://fcm.googleapis.com/fcm/send/unknown" });
  assert.equal(stranger.body.reason, "code-required");

  assert.equal((await post(RED, "unsubscribe", { endpoint: renewed.endpoint })).statusCode, 200);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed, code required" });
});

test("ten wrong codes pause the registration of new devices", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { RED, node, configNode } = setup({ subscribeConfig: { credentials: { code: CODE } } });
  const known = createSubscription();
  assert.equal((await post(RED, "subscribe", { subscription: known, code: CODE })).statusCode, 201);

  for (let attempt = 0; attempt < 10; attempt += 1) {
    t.mock.timers.tick(1000);
    assert.equal((await subscribe(RED, { code: `wrong-code-${attempt}` })).body.reason, "code-invalid");
  }
  assert.equal(node.warnings.length, 1);
  assert.match(node.warnings[0], /too many wrong registration codes.*10 min/);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "yellow", shape: "ring", text: "registration paused: wrong codes" });

  // During the pause even the right code is refused, otherwise guessing could go on.
  const locked = await subscribe(RED, { code: CODE });
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.body.reason, "code-locked");
  assert.equal(locked.headers["Retry-After"], "591");
  assert.equal((await subscribe(RED, { code: "another wrong code" })).statusCode, 429);
  // Requests without a code are no guesses, and known devices are not affected.
  assert.equal((await subscribe(RED)).body.reason, "code-required");
  assert.equal((await post(RED, "subscribe", { subscription: known })).statusCode, 200);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "yellow", shape: "ring", text: "registration paused: wrong codes" });
  assert.equal(node.warnings.length, 1);

  t.mock.timers.tick(592 * 1000);
  await settle();
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed, code required" });
  assert.equal((await subscribe(RED, { code: CODE })).statusCode, 201);
  assert.equal(await configNode.store.count(), 2);
});

test("limits new registrations per hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { RED, node, configNode } = setup({ subscribeConfig: { maxNewPerHour: "2" } });
  assert.equal(node.maxNewPerHour, 2);

  const first = createSubscription();
  assert.equal((await post(RED, "subscribe", { subscription: first })).statusCode, 201);
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal((await subscribe(RED)).statusCode, 201);

  const refused = await subscribe(RED);
  assert.equal(refused.statusCode, 429);
  assert.deepEqual(refused.body, { error: "too many new subscriptions, try again later", reason: "rate-limited" });
  assert.equal(refused.headers["Retry-After"], "3000");
  assert.equal((await subscribe(RED)).statusCode, 429);
  assert.equal(node.warnings.length, 1);
  assert.match(node.warnings[0], /limit of 2 new subscriptions per hour/);
  // Known devices can still refresh their entry.
  assert.equal((await post(RED, "subscribe", { subscription: first })).statusCode, 200);

  t.mock.timers.tick(50 * 60 * 1000);
  assert.equal((await subscribe(RED)).statusCode, 201);
  assert.equal((await subscribe(RED)).statusCode, 429);
  assert.equal(await configNode.store.count(), 3);
});

test("the hourly limit defaults to 10 and can be switched off", async () => {
  const byDefault = setup();
  assert.equal(byDefault.node.maxNewPerHour, 10);
  for (let count = 0; count < 10; count += 1) {
    assert.equal((await subscribe(byDefault.RED)).statusCode, 201);
  }
  assert.equal((await subscribe(byDefault.RED)).statusCode, 429);

  const unlimited = setup({ subscribeConfig: { maxNewPerHour: 0 } });
  for (let count = 0; count < 15; count += 1) {
    assert.equal((await subscribe(unlimited.RED)).statusCode, 201);
  }
  assert.equal(setup({ subscribeConfig: { maxNewPerHour: "-3" } }).node.maxNewPerHour, 10);
  assert.equal(setup({ subscribeConfig: { maxNewPerHour: "" } }).node.maxNewPerHour, 10);
});

test("a refused subscription does not count towards the hourly limit", async () => {
  const { RED } = setup({ maxSubscriptions: "1", subscribeConfig: { maxNewPerHour: 2 } });
  assert.equal((await subscribe(RED)).statusCode, 201);
  for (let count = 0; count < 3; count += 1) {
    assert.equal((await subscribe(RED)).statusCode, 507);
  }
});

test("the registration code stays a credential", async () => {
  const { RED, node, userDir, typeOptions } = setup({ subscribeConfig: { credentials: { code: CODE } } });
  assert.deepEqual(typeOptions.get("web-push subscribe"), { credentials: { code: { type: "text" } } });

  await subscribe(RED, { code: "not the right code" });
  await subscribe(RED, { code: CODE });
  const index = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/push/" });
  const app = await call(RED.httpNode.find("GET", "/push/app.js"), {});

  const { credentials, ...properties } = node;
  assert.deepEqual(credentials, { code: CODE });
  const visible = JSON.stringify([properties.statusCalls, properties.sent, properties.warnings, properties.errors, index.body, app.body])
    + Object.values(properties).filter((value) => typeof value === "string").join(" ")
    + fs.readFileSync(path.join(userDir, "web-push", "cfg-1.json"), "utf8");
  assert.equal(visible.includes(CODE), false);
});

test("the page is served in the language of the node, or of the browser that asks", async () => {
  const lang = (res) => res.body.match(/<html lang="([^"]*)">/)[1];
  const visit = (RED, acceptLanguage) => call(
    RED.httpNode.find("GET", "/push/"),
    { originalUrl: "/push/", headers: acceptLanguage === undefined ? {} : { "accept-language": acceptLanguage } },
  );

  // A fixed language does not look at the browser.
  const german = setup({ subscribeConfig: { language: "de" } });
  assert.equal(german.node.language, "de");
  const fixed = await visit(german.RED, "en-US,en;q=0.9");
  assert.equal(lang(fixed), "de");
  assert.equal("Vary" in fixed.headers, false);
  assert.equal(lang(await visit(setup({ subscribeConfig: { language: "en" } }).RED, "de")), "en");

  const auto = setup({ subscribeConfig: { language: "auto" } });
  assert.equal(auto.node.language, "auto");
  for (const [header, expected] of [
    ["de-DE,de;q=0.9,en;q=0.8", "de"],
    ["de-AT", "de"],
    ["en-US,en;q=0.9,de;q=0.8", "en"],
    ["fr-FR,fr;q=0.9,de;q=0.5,en;q=0.4", "de"],
    ["fr, en;q=0.6, de;q=0.5", "en"],
    ["fr-FR,fr;q=0.9", "en"],
    ["de;q=0, en", "en"],
    ["*", "en"],
    ["", "en"],
    [undefined, "en"],
  ]) {
    const res = await visit(auto.RED, header);
    assert.equal(lang(res), expected, String(header));
    // A cache between the device and Node-RED must not hand German to the next browser.
    assert.equal(res.headers.Vary, "Accept-Language", String(header));
    assert.match(res.body, expected === "de" ? /Benachrichtigungen aktivieren/ : /Enable notifications/, String(header));
  }
  // A request without headers at all, as from a test of the route.
  assert.equal(lang(await call(auto.RED.httpNode.find("GET", "/push/"), { originalUrl: "/push/" })), "en");

  // Nodes saved before the setting existed, and values the editor does not offer, mean English.
  for (const language of [undefined, "", "fr", "AUTO", 7]) {
    const { node, RED } = setup({ subscribeConfig: { language } });
    assert.equal(node.language, "en", String(language));
    assert.equal(lang(await visit(RED, "de")), "en", String(language));
  }
});

test("the page of a device changes the name it is listed under", async () => {
  const { RED, node, configNode } = setup();
  const subscription = createSubscription();
  const appUrl = "https://nodered.example/push/";
  await post(RED, "subscribe", { subscription, name: "Tablet", appUrl });
  const { id } = node.sent[0].payload;

  const renamed = await post(RED, "rename", { endpoint: subscription.endpoint, name: "  Küche\n " });
  assert.equal(renamed.statusCode, 200);
  assert.deepEqual(renamed.body, { ok: true, name: "Küche" });
  assert.equal((await configNode.store.get(subscription.endpoint)).name, "Küche");
  // Flows hear of the new name like of any other change of the entry.
  assert.deepEqual(node.sent[1], {
    topic: "updated",
    payload: { name: "Küche", endpointHost: "fcm.googleapis.com", id },
    subscription: { ...subscription, name: "Küche", appUrl },
  });

  // The same name again changes nothing: no event, and the file is not written.
  let writes = 0;
  const persist = configNode.store.persist.bind(configNode.store);
  configNode.store.persist = () => { writes += 1; return persist(); };
  const same = await post(RED, "rename", { endpoint: subscription.endpoint, name: " Küche " });
  assert.deepEqual(same.body, { ok: true, name: "Küche" });
  assert.equal(node.sent.length, 2);
  assert.equal(writes, 0);

  // The name is cut like every device name.
  const long = await post(RED, "rename", { endpoint: subscription.endpoint, name: "x".repeat(100) });
  assert.equal(long.body.name, "x".repeat(64));

  // An empty name takes the name away.
  const cleared = await post(RED, "rename", { endpoint: subscription.endpoint, name: "   " });
  assert.deepEqual(cleared.body, { ok: true });
  assert.equal("name" in (await configNode.store.get(subscription.endpoint)), false);
  assert.deepEqual(node.sent.at(-1).payload, { name: undefined, endpointHost: "fcm.googleapis.com", id });
  assert.deepEqual(node.sent.at(-1).subscription, { ...subscription, appUrl });
  const events = node.sent.length;

  // The store keeps an endpoint the way the URL parser writes it; the page may spell it differently.
  const spelled = subscription.endpoint.replace("https://fcm.googleapis.com", "HTTPS://FCM.googleapis.com:443");
  assert.deepEqual((await post(RED, "rename", { endpoint: spelled, name: "Tablet" })).body, { ok: true, name: "Tablet" });
  assert.equal(node.sent.length, events + 1);

  // What is no request of a registered device.
  const notString = await post(RED, "rename", { endpoint: subscription.endpoint, name: 42 });
  assert.equal(notString.statusCode, 400);
  assert.deepEqual(notString.body, { error: "name must be a string" });
  assert.equal((await post(RED, "rename", { endpoint: subscription.endpoint })).statusCode, 400);
  for (const endpoint of [undefined, "", 42, null, { href: subscription.endpoint }]) {
    const res = await post(RED, "rename", { endpoint, name: "x" });
    assert.equal(res.statusCode, 400, String(endpoint));
    assert.deepEqual(res.body, { error: "endpoint is missing" });
  }
  for (const endpoint of ["https://fcm.googleapis.com/fcm/send/unknown", "not a url", "constructor"]) {
    const res = await post(RED, "rename", { endpoint, name: "x" });
    assert.equal(res.statusCode, 404, endpoint);
    assert.deepEqual(res.body, { error: "device is not registered", reason: "not-registered" });
  }
  // A body that is JSON, but no object.
  assert.equal((await call(RED.httpNode.find("POST", "/push/rename"), createStreamRequest("null"))).statusCode, 400);
  assert.equal((await call(RED.httpNode.find("POST", "/push/rename"), createStreamRequest("[]"))).statusCode, 400);
  assert.equal((await configNode.store.get(subscription.endpoint)).name, "Tablet");
  assert.equal(node.sent.length, events + 1);
  assert.deepEqual(node.errors, []);
});

test("a blocked device cannot change its name or ask for a test", async () => {
  const calls = [];
  const { RED, node, configNode } = setup({ sendPush: async () => { calls.push(1); return { statusCode: 201 }; } });
  const subscription = createSubscription();
  await post(RED, "subscribe", { subscription, name: "Guest" });
  await configNode.store.setBlocked([node.sent[0].payload.id], true);

  for (const [route, body] of [["rename", { endpoint: subscription.endpoint, name: "Kitchen" }], ["test", { endpoint: subscription.endpoint }]]) {
    const res = await post(RED, route, body);
    assert.equal(res.statusCode, 403, route);
    assert.deepEqual(res.body, { error: "device is blocked", reason: "blocked" }, route);
  }
  // Otherwise it could take the name of another device while it waits in the list.
  assert.equal((await configNode.store.get(subscription.endpoint)).name, "Guest");
  assert.equal(calls.length, 0);
  assert.equal(node.sent.length, 1);
});

test("a device may change its name ten times in five minutes", async () => {
  let time = Date.UTC(2026, 11, 20, 12, 0, 0);
  const { RED, node, configNode } = setup({ now: () => time });
  const subscription = createSubscription();
  const neighbour = createSubscription();
  await post(RED, "subscribe", { subscription, name: "Tablet" });
  await post(RED, "subscribe", { subscription: neighbour, name: "Phone" });

  for (let count = 1; count <= 10; count += 1) {
    time += 1000;
    assert.equal((await post(RED, "rename", { endpoint: subscription.endpoint, name: `Name ${count}` })).statusCode, 200, String(count));
  }
  // Every new name is a write of the store file.
  const refused = await post(RED, "rename", { endpoint: subscription.endpoint, name: "Name 11" });
  assert.equal(refused.statusCode, 429);
  assert.deepEqual(refused.body, { error: "too many requests, try again later", reason: "too-many-requests" });
  assert.equal(refused.headers["Retry-After"], "291");
  assert.equal((await configNode.store.get(subscription.endpoint)).name, "Name 10");
  // The name the device already has is no change and is still answered.
  assert.equal((await post(RED, "rename", { endpoint: subscription.endpoint, name: "Name 10" })).statusCode, 200);
  // The limit belongs to one device.
  assert.equal((await post(RED, "rename", { endpoint: neighbour.endpoint, name: "Other" })).statusCode, 200);

  time += 291 * 1000;
  assert.equal((await post(RED, "rename", { endpoint: subscription.endpoint, name: "Name 11" })).statusCode, 200);
  assert.equal((await post(RED, "rename", { endpoint: subscription.endpoint, name: "Name 12" })).statusCode, 429);
  assert.deepEqual(node.warnings, []);
});

test("the page of a device asks for a test notification to itself", async () => {
  const calls = [];
  let answer = () => ({ statusCode: 201 });
  const { RED, node, configNode, keys } = setup({
    subscribeConfig: { title: "Haus", language: "de" },
    date: () => new Date(2026, 11, 20, 14, 32, 5),
    sendPush: async (subscription, payload, options) => {
      calls.push({ subscription, payload: JSON.parse(payload), options });
      return answer();
    },
  });
  const tablet = createSubscription("web.push.apple.com");
  const phone = createSubscription();
  const appUrl = "https://nodered.example/push/";
  await post(RED, "subscribe", { subscription: tablet, name: "Tablet", appUrl });
  await post(RED, "subscribe", { subscription: phone, name: "Phone" });
  const events = node.sent.length;

  const sent = await post(RED, "test", { endpoint: tablet.endpoint });
  assert.equal(sent.statusCode, 200);
  assert.deepEqual(sent.body, { ok: true });
  // Only the device that asked gets it, with the title and in the language of its page.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].subscription.endpoint, tablet.endpoint);
  assert.deepEqual(calls[0].payload, {
    web_push: 8030,
    notification: { title: "Haus", body: "Testnachricht (14:32:05)", tag: "web-push-test", navigate: appUrl },
  });
  assert.deepEqual(calls[0].options, {
    TTL: 300,
    urgency: "high",
    vapidDetails: { subject: "mailto:admin@example.invalid", ...keys },
    timeout: 15000,
  });
  // The device list shows that the way to the device works.
  assert.equal(typeof (await configNode.store.get(tablet.endpoint)).lastSuccessAt, "string");
  // A test is no change of a device: no flow hears of it.
  assert.equal(node.sent.length, events);

  // What the push service says when it refuses, in the words of msg.webPush.
  answer = () => { throw Object.assign(new Error("Received unexpected response code"), { statusCode: 403, body: "detail from the push service" }); };
  const refused = await post(RED, "test", { endpoint: phone.endpoint });
  assert.equal(refused.statusCode, 502);
  assert.deepEqual(refused.body, { error: "push service answered HTTP 403" });
  assert.equal((await configNode.store.get(phone.endpoint)).failures, 1);
  answer = () => { throw Object.assign(new Error("connect ECONNREFUSED 192.0.2.1:443"), { code: "ECONNREFUSED" }); };
  assert.deepEqual((await post(RED, "test", { endpoint: phone.endpoint })).body, { error: "push service not reachable (ECONNREFUSED)" });

  // A subscription that the push service gave up leaves the store, and flows hear of it.
  answer = () => { throw Object.assign(new Error("gone"), { statusCode: 410 }); };
  const { id } = await configNode.store.get(phone.endpoint);
  const expired = await post(RED, "test", { endpoint: phone.endpoint });
  assert.equal(expired.statusCode, 410);
  assert.deepEqual(expired.body, { error: "subscription has expired", reason: "expired" });
  assert.equal(await configNode.store.has(phone.endpoint), false);
  assert.equal(node.sent.length, events + 1);
  assert.deepEqual(node.sent.at(-1), {
    topic: "unsubscribed",
    payload: { name: "Phone", endpointHost: "fcm.googleapis.com", id },
    subscription: { ...phone, name: "Phone" },
  });

  // A device the store does not have, and a request that names none.
  const unknown = await post(RED, "test", { endpoint: phone.endpoint });
  assert.equal(unknown.statusCode, 404);
  assert.deepEqual(unknown.body, { error: "device is not registered", reason: "not-registered" });
  assert.equal((await post(RED, "test", {})).statusCode, 400);
  assert.equal((await call(RED.httpNode.find("POST", "/push/test"), createStreamRequest("null"))).statusCode, 400);
  assert.equal((await call(RED.httpNode.find("POST", "/push/test"), createStreamRequest('"text"'))).statusCode, 400);
  assert.equal(calls.length, 4);
  assert.deepEqual(node.errors, []);
  assert.deepEqual(configNode.errors, []);
  // Nothing of the answers names an endpoint or a key.
  const answers = JSON.stringify([sent.body, refused.body, expired.body, unknown.body]);
  assert.equal(answers.includes("/fcm/send/"), false);
  assert.equal(answers.includes(keys.privateKey), false);
});

test("the test notification speaks the language the browser asked the page in", async () => {
  const bodies = [];
  const { RED } = setup({
    subscribeConfig: { title: "Home", language: "auto" },
    date: () => new Date(2026, 11, 20, 7, 5, 9),
    sendPush: async (subscription, payload) => { bodies.push(JSON.parse(payload).notification); return { statusCode: 201 }; },
  });
  const subscription = createSubscription();
  await post(RED, "subscribe", { subscription });
  await post(RED, "test", { endpoint: subscription.endpoint }, { "accept-language": "de-DE,de;q=0.9" });
  await post(RED, "test", { endpoint: subscription.endpoint }, { "accept-language": "en-GB" });
  await post(RED, "test", { endpoint: subscription.endpoint });
  assert.deepEqual(bodies.map(({ title, body }) => [title, body]), [
    ["Home", "Testnachricht (07:05:09)"],
    ["Home", "Test notification (07:05:09)"],
    ["Home", "Test notification (07:05:09)"],
  ]);
});

test("a device may ask for five test notifications in five minutes", async () => {
  let time = Date.UTC(2026, 11, 20, 12, 0, 0);
  const calls = [];
  const { RED, node } = setup({ now: () => time, sendPush: async (subscription) => { calls.push(subscription.endpoint); return { statusCode: 201 }; } });
  const subscription = createSubscription();
  const neighbour = createSubscription();
  await post(RED, "subscribe", { subscription });
  await post(RED, "subscribe", { subscription: neighbour });

  for (let count = 1; count <= 5; count += 1) {
    time += 10 * 1000;
    assert.equal((await post(RED, "test", { endpoint: subscription.endpoint })).statusCode, 200, String(count));
  }
  const refused = await post(RED, "test", { endpoint: subscription.endpoint });
  assert.equal(refused.statusCode, 429);
  assert.deepEqual(refused.body, { error: "too many requests, try again later", reason: "too-many-requests" });
  assert.equal(refused.headers["Retry-After"], "260");
  assert.equal(calls.length, 5);
  // Every device has its own five, and a refused request is not counted.
  assert.equal((await post(RED, "test", { endpoint: neighbour.endpoint })).statusCode, 200);
  time += 259 * 1000;
  assert.equal((await post(RED, "test", { endpoint: subscription.endpoint })).statusCode, 429);
  time += 1000;
  assert.equal((await post(RED, "test", { endpoint: subscription.endpoint })).statusCode, 200);
  assert.equal(calls.filter((endpoint) => endpoint === subscription.endpoint).length, 6);
  // An attempt that the push service refused counts like one it accepted.
  assert.deepEqual(node.warnings, []);
});

test("the routes for the name, the test and the messages only take JSON that the page itself sent", async () => {
  const calls = [];
  const { RED, configNode } = setup({ sendPush: async () => { calls.push(1); return { statusCode: 201 }; } });
  const subscription = createSubscription();
  await post(RED, "subscribe", { subscription, name: "Tablet" });

  const requests = [
    ["rename", { endpoint: subscription.endpoint, name: "Other" }],
    ["test", { endpoint: subscription.endpoint }],
    ["messages", { endpoint: subscription.endpoint, auth: subscription.keys.auth }],
    ["delete-message", { endpoint: subscription.endpoint, auth: subscription.keys.auth, id: "a" }],
  ];
  for (const [route, body] of requests) {
    assert.equal((await post(RED, route, body, { "content-type": "text/plain" })).statusCode, 415, route);
    for (const site of ["cross-site", "same-site", "none"]) {
      assert.equal((await post(RED, route, body, { "sec-fetch-site": site })).statusCode, 403, `${route} ${site}`);
    }
    assert.equal((await post(RED, route, body, { origin: "https://evil.example", host: "nodered.example" })).statusCode, 403, route);
    // Larger than the app ever needs.
    assert.equal((await post(RED, route, { ...body, padding: "x".repeat(9000) })).statusCode, 413, route);
    assert.equal((await call(RED.httpNode.find("POST", `/push/${route}`), createStreamRequest("{not json"))).statusCode, 400, route);
  }
  assert.equal((await configNode.store.get(subscription.endpoint)).name, "Tablet");
  assert.equal(calls.length, 0);

  assert.equal((await post(RED, "rename", { endpoint: subscription.endpoint, name: "Other" }, { "sec-fetch-site": "same-origin" })).statusCode, 200);
  assert.equal((await post(RED, "test", { endpoint: subscription.endpoint }, { "sec-fetch-site": "same-origin" })).statusCode, 200);
  assert.equal(calls.length, 1);
});

test("a store that fails during a rename, a test or the list of messages is reported like any store failure", async () => {
  const { RED, node, configNode } = setup({ sendPush: async () => ({ statusCode: 201 }) });
  const subscription = createSubscription();
  await post(RED, "subscribe", { subscription, name: "Tablet" });
  await storeSettled(configNode);

  const failure = Object.assign(new Error("EACCES: permission denied, open '/data/web-push/cfg-1.json'"), { code: "EACCES", syscall: "open" });
  configNode.store.get = async () => { throw failure; };
  const renamed = await post(RED, "rename", { endpoint: subscription.endpoint, name: "Other" });
  assert.equal(renamed.statusCode, 500);
  assert.deepEqual(renamed.body, { error: "name could not be stored" });
  const tested = await post(RED, "test", { endpoint: subscription.endpoint });
  assert.equal(tested.statusCode, 500);
  assert.deepEqual(tested.body, { error: "test notification failed" });
  const messages = await post(RED, "messages", { endpoint: subscription.endpoint, auth: subscription.keys.auth });
  assert.equal(messages.statusCode, 500);
  assert.deepEqual(messages.body, { error: "messages could not be read" });
  const deleted = await post(RED, "delete-message", { endpoint: subscription.endpoint, auth: subscription.keys.auth, id: "a" });
  assert.equal(deleted.statusCode, 500);
  assert.deepEqual(deleted.body, { error: "message could not be deleted" });
  assert.deepEqual(node.statusCalls.at(-1), { fill: "red", shape: "ring", text: "store error" });
  // Once per cause, as for the other routes.
  assert.deepEqual(node.errors, ["subscription store: EACCES: permission denied, open '/data/web-push/cfg-1.json'"]);
});

test("applies httpNodeMiddleware to every route", async () => {
  const first = (req, res, next) => next();
  const second = (req, res, next) => next();

  const single = setup({ settings: { httpNodeMiddleware: first } });
  const list = setup({ settings: { httpNodeMiddleware: [first, [second]] } });
  const none = setup({ settings: { httpNodeMiddleware: "not a function" } });
  for (const [method, routePath] of ROUTES) {
    const handler = single.RED.httpNode.find(method, routePath);
    assert.equal(typeof handler, "function", routePath);
    assert.deepEqual(single.RED.httpNode.chain(method, routePath), [first, handler]);
    assert.deepEqual(list.RED.httpNode.chain(method, routePath), [first, second, list.RED.httpNode.find(method, routePath)]);
    assert.equal(none.RED.httpNode.chain(method, routePath).length, 1);
  }

  // Closing the node must not take along a foreign route that uses the same middleware.
  single.RED.httpNode.get("/other", first, () => {});
  await new Promise((resolve) => single.node.handlers.get("close")(resolve));
  assert.deepEqual(single.RED.httpNode._router.stack.map((layer) => layer.route.path), ["/other"]);
});

test("removes its routes on close", async () => {
  const { RED, node } = setup();
  assert.equal(RED.httpNode._router.stack.length, ROUTES.length);
  await new Promise((resolve) => node.handlers.get("close")(resolve));
  assert.equal(RED.httpNode._router.stack.length, 0);
});

test("does not serve anything with an invalid config, path or registration code", () => {
  const invalidKey = setup({ configOverrides: { publicKey: "short" } });
  assert.equal(invalidKey.RED.httpNode._router.stack.length, 0);
  assert.deepEqual(invalidKey.node.statusCalls[0], { fill: "red", shape: "ring", text: "invalid config" });
  assert.equal(JSON.stringify(invalidKey.node.errors).includes(invalidKey.keys.privateKey), false);

  const invalidPath = setup({ subscribeConfig: { path: "/../admin" } });
  assert.equal(invalidPath.RED.httpNode._router.stack.length, 0);
  assert.deepEqual(invalidPath.node.statusCalls[0], { fill: "red", shape: "ring", text: "invalid path" });

  // A short code is refused instead of silently protecting less than expected.
  const shortCode = setup({ subscribeConfig: { credentials: { code: "1234567" } } });
  assert.equal(shortCode.RED.httpNode._router.stack.length, 0);
  assert.deepEqual(shortCode.node.statusCalls[0], { fill: "red", shape: "ring", text: "registration code too short" });
  assert.deepEqual(shortCode.node.errors, ["registration code needs at least 8 characters"]);
  assert.equal(setup({ subscribeConfig: { credentials: { code: "12345678" } } }).RED.httpNode._router.stack.length, ROUTES.length);
  assert.equal(setup({ subscribeConfig: { credentials: { code: "   " } } }).RED.httpNode._router.stack.length, ROUTES.length);
});

const PATH_IN_USE = { fill: "red", shape: "ring", text: "path already in use" };

test("a second page on the same path turns red and names the first", async () => {
  const { RED, node, configNode, addPage } = setup({ subscribeConfig: { name: "Kitchen" } });
  // Without regard to case and to a slash at the end, like Express.
  const second = addPage({ id: "sub-2", path: "/Push/" });
  await deployed(RED, configNode);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed" });
  assert.deepEqual(node.errors, []);
  assert.deepEqual(second.statusCalls.at(-1), PATH_IN_USE);
  const problem = 'path /Push/ is already in use by the web-push subscribe node "Kitchen" (sub-1), which answers first: choose another path for this page';
  assert.deepEqual(second.errors, [problem]);

  // The problem outlasts a new device and the next deploy, but is logged only once.
  await subscribe(RED);
  await storeSettled(configNode);
  assert.equal(node.statusCalls.at(-1).text, "1 subscribed");
  assert.deepEqual(second.statusCalls.at(-1), PATH_IN_USE);
  await deployed(RED, configNode);
  assert.deepEqual(second.statusCalls.at(-1), PATH_IN_USE);
  assert.deepEqual(second.errors, [problem]);

  // The second page answers as soon as the first one is gone.
  await close(node);
  await deployed(RED, configNode);
  assert.deepEqual(second.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed" });
  // Whoever comes later has to wait, also the one that was first before.
  const late = addPage({ id: "sub-1" });
  await deployed(RED, configNode);
  assert.deepEqual(late.errors, ["path /push/ is already in use by the web-push subscribe node sub-2, which answers first: choose another path for this page"]);
  assert.deepEqual(late.statusCalls.at(-1), PATH_IN_USE);
  assert.deepEqual(second.errors, [problem]);
  assert.deepEqual(second.statusCalls.at(-1), { fill: "green", shape: "dot", text: "1 subscribed" });
});

test("another node or the editor on the path of a page is named", async () => {
  const { RED, configNode, addPage } = setup();
  RED.httpNode.get("/status", () => {});
  RED.httpNode.get("/ui/", () => {});
  RED.flow.push(
    { id: "in-0", type: "http in", method: "post", url: "/status" },
    { id: "in-1", type: "http in", method: "get", url: "status", name: "" },
    // Of two nodes with the same path the first one answers.
    { id: "in-2", type: "http in", method: "get", url: "/status", name: "" },
  );
  const suffix = ", which answers first: choose another path for this page";
  for (const [id, pagePath, problem] of [
    ["sub-2", "/status", "path /status/ is already in use by the http in node in-1"],
    ["sub-3", "/ui", "path /ui/ is already in use by another node"],
    ["sub-4", "/flows", "path /flows belongs to the Node-RED editor"],
    ["sub-5", "/Settings", "path /Settings belongs to the Node-RED editor"],
  ]) {
    const page = addPage({ id, path: pagePath });
    await deployed(RED, configNode);
    assert.deepEqual(page.statusCalls.at(-1), PATH_IN_USE, pagePath);
    assert.deepEqual(page.errors, [`${problem}${suffix}`]);
  }

  // A route of another node that only answers a single file of the page.
  RED.httpNode.get("/hall/sw.js", () => {});
  const hall = addPage({ id: "sub-6", path: "/hall" });
  await deployed(RED, configNode);
  assert.deepEqual(hall.errors, [`path /hall/sw.js is already in use by another node${suffix}`]);
});

test("a page gets back the route that a closing HTTP In node took along", async () => {
  const { RED, node, configNode } = setup();
  const app = RED.httpNode;
  // When it closes, the HTTP In node removes every route with its path and method.
  app._router.stack = app._router.stack.filter((layer) => layer.route.path !== "/push/");
  assert.equal(app.find("GET", "/push/"), undefined);

  await deployed(RED, configNode);
  for (const [method, routePath] of ROUTES) {
    assert.equal(typeof app.find(method, routePath), "function", routePath);
  }
  assert.equal(app._router.stack.length, ROUTES.length);
  assert.deepEqual(node.errors, []);
  assert.deepEqual(node.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed" });

  // A page that was closed stays away.
  await close(node);
  await deployed(RED, configNode);
  assert.equal(app._router.stack.length, 0);
});

test("a server that does not show its routes is left alone", async () => {
  const { RED, configNode, addPage } = setup();
  let added = 0;
  RED.httpNode = { get: () => { added += 1; }, post: () => { added += 1; } };
  const page = addPage({ id: "sub-2" });
  await deployed(RED, configNode);
  assert.equal(added, ROUTES.length);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(page.statusCalls.at(-1), { fill: "green", shape: "dot", text: "0 subscribed" });
});

test("an unknown push service is refused with a reason, and its host goes to the log", async () => {
  let time = Date.parse("2026-12-20T10:00:00.000Z");
  const { RED, node } = setup({ now: () => time, configOverrides: { pushServices: "push.example.com" } });
  assert.equal((await subscribe(RED, { subscription: createSubscription("push.example.com") })).statusCode, 201);

  const refuse = async () => {
    const res = await subscribe(RED, { subscription: createSubscription("push.example.net:8443") });
    assert.equal(res.statusCode, 400);
    // The page explains the reason in its own language.
    assert.deepEqual(res.body, { error: "subscription endpoint is not a known push service", reason: "unknown-push-service" });
  };
  await refuse();
  // This is what the config node has to name; the rest of the endpoint stays out of the log.
  const line = "refused a subscription of an unknown push service: push.example.net:8443";
  assert.deepEqual(node.warnings, [line]);
  // Anyone who can open the page can cause that line, so it comes once an hour at most.
  time += 60 * 60 * 1000 - 1;
  await refuse();
  assert.deepEqual(node.warnings, [line]);
  time += 1;
  await refuse();
  assert.deepEqual(node.warnings, [line, line]);

  // Whatever else is wrong with a subscription has no such reason.
  const plain = createSubscription();
  const res = await subscribe(RED, { subscription: { ...plain, endpoint: plain.endpoint.replace("https:", "http:") } });
  assert.deepEqual(res.body, { error: "subscription endpoint must use https" });
});

test("a device can leave and renew its subscription in any spelling of its endpoint", async () => {
  const { RED, node, configNode } = setup();
  const subscription = createSubscription();
  await subscribe(RED, { subscription });

  // The store keeps an endpoint the way the URL parser writes it.
  const spelled = subscription.endpoint.replace("https://fcm.googleapis.com/", "HTTPS://FCM.googleapis.com:443/");
  assert.notEqual(spelled, subscription.endpoint);
  const renewed = createSubscription("web.push.apple.com");
  assert.equal((await post(RED, "subscribe", { subscription: renewed, replaces: spelled })).statusCode, 200);
  assert.equal(node.sent[1].topic, "updated");
  assert.equal(node.sent[1].replaces, subscription.endpoint);
  assert.equal(await configNode.store.count(), 1);

  const left = await post(RED, "unsubscribe", { endpoint: renewed.endpoint.replace("web.push", "WEB.Push") });
  assert.deepEqual(left.body, { ok: true });
  assert.equal(await configNode.store.count(), 0);
  assert.equal(node.sent[2].topic, "unsubscribed");
  assert.equal(node.sent[2].subscription.endpoint, renewed.endpoint);

  // What is no address at all belongs to no device.
  assert.deepEqual((await post(RED, "unsubscribe", { endpoint: "no address" })).body, { ok: true });
  assert.equal(node.sent.length, 3);
});

test("the page of a device gets the last messages it was sent, and only those", async () => {
  const { RED, node, configNode } = setup({ sendPush: async () => ({ statusCode: 201 }), configOverrides: { historySize: 2 } });
  const [tablet, phone] = [createSubscription(), createSubscription()];
  await post(RED, "subscribe", { subscription: tablet, name: "Tablet" });
  await post(RED, "subscribe", { subscription: phone, name: "Phone" });
  const events = node.sent.length;
  const messagesOf = ({ endpoint, keys }) => post(RED, "messages", { endpoint, auth: keys.auth });
  const send = async (title, extra, ...devices) => {
    const message = configNode.messageHistory.begin({ title, ...extra }, new Date(Date.UTC(2026, 11, 20, 12)));
    for (const { endpoint } of devices) {
      await configNode.keepMessage(message, endpoint);
    }
  };

  const none = await messagesOf(tablet);
  assert.equal(none.statusCode, 200);
  assert.deepEqual(none.body, { ok: true, messages: [], badge: 0 });
  // What a person is told stays out of every cache on the way.
  assert.equal(none.headers["Cache-Control"], "no-store");

  await send("One", {}, tablet, phone);
  await send("Two", { body: "Cellar", navigate: "/dashboard" }, tablet);
  await send("Three", {}, tablet);
  const { body } = await messagesOf(tablet);
  assert.deepEqual(body.messages.map(({ title, body: text, url, at }) => [title, text, url, at]), [
    ["Three", undefined, undefined, "2026-12-20T12:00:00.000Z"],
    ["Two", "Cellar", "/dashboard", "2026-12-20T12:00:00.000Z"],
  ]);
  assert.deepEqual(Object.keys(body.messages[0]), ["id", "at", "title", "body", "url"]);
  assert.deepEqual((await messagesOf(phone)).body.messages.map(({ title }) => title), ["One"]);
  // The address may be spelled differently, as for the other routes.
  const spelled = phone.endpoint.replace("https://fcm.googleapis.com", "HTTPS://FCM.googleapis.com:443");
  assert.equal((await messagesOf({ ...phone, endpoint: spelled })).body.messages.length, 1);

  // A test from the page is a message like any other.
  await post(RED, "test", { endpoint: phone.endpoint });
  assert.deepEqual((await messagesOf(phone)).body.messages.map(({ title }) => title), ["Haus <Alarm>", "One"]);

  // Reading is no change of the device: no flow hears of it.
  assert.equal(node.sent.length, events);
  assert.deepEqual([...node.errors, ...node.warnings, ...configNode.warnings], []);
});

test("the messages of a device need its secret, which its push service does not have", async () => {
  const { RED, configNode, node } = setup();
  const [tablet, phone] = [createSubscription(), createSubscription()];
  await post(RED, "subscribe", { subscription: tablet, name: "Tablet" });
  await post(RED, "subscribe", { subscription: phone, name: "Phone" });
  await configNode.keepMessage(configNode.messageHistory.begin({ title: "Secret" }, new Date()), tablet.endpoint);

  for (const auth of [undefined, null, "", 42, {}, "AAAA", phone.keys.auth, tablet.keys.p256dh]) {
    const res = await post(RED, "messages", { endpoint: tablet.endpoint, auth });
    assert.equal(res.statusCode, 200, String(auth));
    assert.deepEqual(res.body, { ok: true, messages: [], badge: 0 }, String(auth));
  }

  for (const endpoint of [undefined, "", 42, null]) {
    const res = await post(RED, "messages", { endpoint, auth: tablet.keys.auth });
    assert.equal(res.statusCode, 400, String(endpoint));
    assert.deepEqual(res.body, { error: "endpoint is missing" });
  }
  assert.equal((await call(RED.httpNode.find("POST", "/push/messages"), createStreamRequest("null"))).statusCode, 400);
  const unknown = await post(RED, "messages", { ...tablet, endpoint: createSubscription().endpoint, auth: tablet.keys.auth });
  assert.equal(unknown.statusCode, 404);
  assert.deepEqual(unknown.body, { error: "device is not registered", reason: "not-registered" });

  // A blocked device is not shown what it was sent before either.
  await configNode.store.setBlocked([node.sent[0].payload.id], true);
  const blocked = await post(RED, "messages", { endpoint: tablet.endpoint, auth: tablet.keys.auth });
  assert.equal(blocked.statusCode, 403);
  assert.deepEqual(blocked.body, { error: "device is blocked", reason: "blocked" });
});

test("the page has a list of messages only where they are kept", async () => {
  for (const [historySize, history] of [[undefined, true], [5, true], ["0", false]]) {
    const { RED } = setup({ configOverrides: { historySize } });
    const { body } = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/push/" });
    assert.ok(body.includes(`"history":${history}`), String(historySize));
  }
  // An older page that is still open asks nevertheless and gets an empty list.
  const { RED } = setup({ configOverrides: { historySize: 0 } });
  const subscription = createSubscription();
  await post(RED, "subscribe", { subscription, name: "Tablet" });
  assert.deepEqual((await post(RED, "messages", { endpoint: subscription.endpoint, auth: subscription.keys.auth })).body, { ok: true, messages: [], badge: 0 });
});

test("a device deletes single messages from its own list", async () => {
  const { RED, node, configNode } = setup();
  const [tablet, phone] = [createSubscription(), createSubscription()];
  await post(RED, "subscribe", { subscription: tablet, name: "Tablet" });
  await post(RED, "subscribe", { subscription: phone, name: "Phone" });
  const events = node.sent.length;
  for (const title of ["One", "Two"]) {
    const message = configNode.messageHistory.begin({ title }, new Date());
    await configNode.keepMessage(message, tablet.endpoint);
    await configNode.keepMessage(message, phone.endpoint);
  }
  const listOf = async ({ endpoint, keys }) => (await post(RED, "messages", { endpoint, auth: keys.auth })).body.messages;
  const remove = ({ endpoint, keys }, id, auth = keys.auth) => post(RED, "delete-message", { endpoint, auth, id });
  const titlesOf = async (device) => (await listOf(device)).map(({ title }) => title);
  const [two, one] = await listOf(tablet);

  const deleted = await remove(tablet, two.id);
  assert.equal(deleted.statusCode, 200);
  assert.deepEqual(deleted.body, { ok: true });
  assert.deepEqual(await titlesOf(tablet), ["One"]);
  assert.deepEqual(await titlesOf(phone), ["Two", "One"]);
  // A second tap, or an answer that got lost: the message is gone, and that is what was asked for.
  assert.deepEqual((await remove(tablet, two.id)).body, { ok: true });

  // The endpoint alone does nothing, and the answer does not say so.
  for (const auth of [phone.keys.p256dh, "", null, 5]) {
    assert.deepEqual((await remove(phone, two.id, auth)).body, { ok: true }, String(auth));
  }
  assert.deepEqual(await titlesOf(phone), ["Two", "One"]);

  for (const id of [undefined, null, "", 5, { id: one.id }]) {
    const res = await remove(tablet, id);
    assert.equal(res.statusCode, 400, String(id));
    assert.deepEqual(res.body, { error: "id is missing" });
  }
  assert.equal((await remove({ ...tablet, endpoint: "" }, one.id)).statusCode, 400);
  const unknown = await remove(createSubscription(), one.id);
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.body.reason, "not-registered");
  await configNode.store.setBlocked([node.sent[0].payload.id], true);
  const blocked = await remove(tablet, one.id);
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.body.reason, "blocked");
  await configNode.store.setBlocked([node.sent[0].payload.id], false);
  assert.deepEqual(await titlesOf(tablet), ["One"]);

  // It is no change of the device: no flow hears of it.
  assert.equal(node.sent.length, events);
  assert.deepEqual([...node.errors, ...node.warnings, ...configNode.warnings], []);

  // "Deleted" is said only once it is.
  configNode.messageHistory.remove = async () => { throw new Error("broken"); };
  const failed = await remove(tablet, one.id);
  assert.equal(failed.statusCode, 500);
  assert.deepEqual(failed.body, { error: "message could not be deleted" });
});

test("whoever looks at the list has read it, unless only somebody without the secret asked", async () => {
  const { RED, configNode } = setup();
  const tablet = createSubscription();
  await post(RED, "subscribe", { subscription: tablet, name: "Tablet" });
  const keep = (extra) => configNode.keepMessage(configNode.messageHistory.begin({ title: "One", ...extra }, new Date()), tablet.endpoint);
  const next = async () => {
    const message = configNode.messageHistory.begin({ title: "Next" }, new Date());
    const { badge: number } = await configNode.listFor(message, tablet.endpoint);
    configNode.messageHistory.withdraw(message, tablet);
    return number;
  };
  const look = (auth = tablet.keys.auth) => post(RED, "messages", { endpoint: tablet.endpoint, auth });
  await keep();
  assert.equal(await next(), 2);
  await look(createSubscription().keys.auth);
  assert.equal(await next(), 2);
  assert.equal((await look()).body.badge, 0);
  assert.equal(await next(), 1);

  // A message that comes just now is in the list, or unread, or both, but never neither.
  const { list } = configNode.messageHistory;
  configNode.messageHistory.list = async function listLater(device) {
    configNode.messageHistory.list = list;
    await keep();
    return list.call(this, device);
  };
  assert.equal((await look()).body.messages.length, 2);
  assert.equal(await next(), 2);

  // The number of a flow is not for the page to take away.
  await keep({ app_badge: "5" });
  assert.equal((await look()).body.badge, undefined);
});
