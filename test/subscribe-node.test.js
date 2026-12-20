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
const ROUTES = [
  ["GET", "/push/"],
  ["GET", "/push/app.js"],
  ["GET", "/push/sw.js"],
  ["GET", "/push/manifest.webmanifest"],
  ["GET", "/push/icon.svg"],
  ["POST", "/push/subscribe"],
  ["POST", "/push/unsubscribe"],
];

function setup({ subscribeConfig = {}, configOverrides = {}, maxSubscriptions, settings = {} } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-user-"));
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

test("serves the web app with the public key and escaped title", async () => {
  const { RED, keys } = setup();
  const index = await call(RED.httpNode.find("GET", "/push/"), { originalUrl: "/root/push/" });
  assert.match(index.headers["Content-Type"], /text\/html/);
  assert.match(index.headers["Content-Security-Policy"], /default-src 'self'/);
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

  const again = await post(RED, "subscribe", JSON.parse(body));
  assert.equal(again.statusCode, 200);
  assert.equal(node.sent[1].topic, "updated");

  const removed = await post(RED, "unsubscribe", { endpoint: subscription.endpoint });
  assert.equal(removed.statusCode, 200);
  assert.equal(node.sent[2].topic, "unsubscribed");
  assert.equal(await configNode.store.count(), 0);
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
  assert.equal(RED.httpNode._router.stack.length, 7);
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
  assert.equal(setup({ subscribeConfig: { credentials: { code: "12345678" } } }).RED.httpNode._router.stack.length, 7);
  assert.equal(setup({ subscribeConfig: { credentials: { code: "   " } } }).RED.httpNode._router.stack.length, 7);
});
