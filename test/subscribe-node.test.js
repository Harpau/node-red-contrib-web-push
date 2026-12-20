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
];

/** `prepare(userDir)` runs before the nodes start, for example to place a store file. */
function setup({ subscribeConfig = {}, configOverrides = {}, maxSubscriptions, settings = {}, prepare } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-user-"));
  prepare?.(userDir);
  const nodes = {};
  const { RED, registeredTypes, typeOptions } = createFakeRed({ nodes, settings: { userDir, ...settings } });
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
  return { RED, node, configNode: nodes["cfg-1"], keys, userDir, typeOptions };
}

async function call(handler, req) {
  const res = createFakeResponse();
  await handler(req, res);
  return res;
}

/** Posts an already parsed JSON body to one of the two POST routes. */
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
  assert.deepEqual(res.body, { ok: true });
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

  // What the page sends on every later visit: no name.
  assert.equal((await post(RED, "subscribe", { subscription, appUrl })).statusCode, 200);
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
  await post(RED, "subscribe", { subscription: nameless });
  await post(RED, "subscribe", { subscription: nameless });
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
