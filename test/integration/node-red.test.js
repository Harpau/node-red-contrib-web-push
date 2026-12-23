"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { isAnsweredByEditor } = require("../../lib/http-routes");
const { createCertificate, startPushService } = require("../helpers/browser");
const { createSubscription } = require("../helpers/fixtures");
const { APP_TITLE, findNodeRed, startNodeRed } = require("../helpers/node-red-instance");

// These tests run the package inside a real Node-RED, because the points they
// cover depend on how Node-RED handles requests before the nodes see them:
// which body parser runs first, and whether httpNodeMiddleware is applied.
// The unit tests use a stand-in for Node-RED and cannot show that.

const CODE = "k7q2-m9xf-3rtp";
const redJs = findNodeRed();
const skip = redJs ? false : "node-red is not installed (npm install --no-save node-red, or set NODE_RED_PATH)";

const MIDDLEWARE = `httpNodeMiddleware: function (req, res, next) {
    if (req.headers["x-test-block"]) {
      res.status(418).end();
      return;
    }
    res.set("X-Test-Middleware", "applied");
    next();
  },`;

const VARIANTS = [
  // The default: the editor API shares the root path with the HTTP nodes, so
  // its body parser reads every JSON request first.
  { name: "editor and HTTP nodes on the same root path", adminRoot: "", extraSettings: MIDDLEWARE },
  // Here nothing parses the body before the subscribe node does.
  { name: "editor below its own root path", adminRoot: "/admin", extraSettings: `${MIDDLEWARE}\n  httpAdminRoot: "/admin",` },
];

// Two users of the editor, each known by a token: one may do everything, one may only read.
const ADMIN_AUTH = `adminAuth: {
    type: "credentials",
    users: [],
    tokens: function (token) {
      const users = {
        "full-access-token": { username: "admin", permissions: "*" },
        "read-only-token": { username: "reader", permissions: "read" },
      };
      return Promise.resolve(users[token] || null);
    },
  },`;

// The file store of Node-RED without its cache: such a context can only be
// read with a callback.
const FILE_CONTEXT = 'contextStorage: { default: { module: "localfilesystem", config: { cache: false } } },';

// Where the editor finds the file that draws the QR code of the subscribe
// dialog, relative to its own address.
const QR_SCRIPT = "resources/@compeso/node-red-contrib-web-push/qr.js";
const PNG_ICONS = ["icon-192.png", "icon-512.png", "icon-maskable-512.png"];
const GET_ROUTES = [
  "/push/",
  "/push/app.js",
  "/push/sw.js",
  "/push/manifest.webmanifest",
  "/push/icon.svg",
  ...PNG_ICONS.map((file) => `/push/${file}`),
];
const iconFile = (file) => fs.readFileSync(path.join(__dirname, "..", "..", "lib", "icons", file));

function post(instance, route, body, headers = {}) {
  return instance.request({
    method: "POST",
    path: `/push/${route}`,
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** A request to the test flow of the helper: a GET without `body`, otherwise a POST with JSON. */
function flow(instance, route, body) {
  if (body === undefined) {
    return instance.request({ path: `/test-flow/${route}` });
  }
  return instance.request({
    method: "POST",
    path: `/test-flow/${route}`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

if (!redJs && process.env.REQUIRE_NODE_RED === "1") {
  test("Node-RED is available for the integration tests", () => {
    assert.fail("REQUIRE_NODE_RED is set, but node-red was not found");
  });
}

for (const variant of VARIANTS) {
  test(`real Node-RED: ${variant.name}`, { skip, timeout: 120_000 }, async (t) => {
    const { version } = JSON.parse(fs.readFileSync(path.join(path.dirname(redJs), "package.json"), "utf8"));
    t.diagnostic(`Node-RED ${version}`);

    const instance = await startNodeRed({ redJs, extraSettings: variant.extraSettings, code: CODE, maxNewPerHour: 3 });
    t.after(() => instance.stop());
    const first = createSubscription();

    await t.test("serves the app and applies httpNodeMiddleware to every route", async () => {
      for (const route of GET_ROUTES) {
        const res = await instance.request({ path: route });
        assert.equal(res.status, 200, route);
        assert.equal(res.headers["x-test-middleware"], "applied", route);
        assert.equal((await instance.request({ path: route, headers: { "X-Test-Block": "1" } })).status, 418, route);
      }
      for (const route of ["subscribe", "unsubscribe", "rename", "messages", "delete-message", "test"]) {
        const blocked = await post(instance, route, { subscription: first, code: CODE, endpoint: first.endpoint, name: "Tablet" }, { "X-Test-Block": "1" });
        assert.equal(blocked.status, 418, route);
      }
      const index = await instance.request({ path: "/push/", headers: { "Accept-Language": "de-DE,de;q=0.9" } });
      // The node names its language, so the page does not follow the browser.
      assert.match(index.text, /<html lang="en">/);
      assert.equal(index.headers.vary, undefined);
      const page = (await instance.request({ path: "/push/" })).text;
      assert.match(page, /<link rel="manifest" href="manifest\.webmanifest" crossorigin="use-credentials">/);
      assert.match(page, /"codeRequired":true/);
      assert.match(page, /<title>Workshop &amp; Garden Alerts<\/title>/);
      // iOS suggests short_name as the name of the home screen app.
      const manifest = JSON.parse((await instance.request({ path: "/push/manifest.webmanifest" })).text);
      assert.equal(manifest.name, APP_TITLE);
      assert.equal(manifest.short_name, APP_TITLE);
      assert.equal(instance.stored().length, 0);
    });

    await t.test("serves the icons unchanged", async () => {
      const manifest = JSON.parse((await instance.request({ path: "/push/manifest.webmanifest" })).text);
      assert.deepEqual(manifest.icons.map(({ src }) => src), PNG_ICONS);
      for (const file of PNG_ICONS) {
        const res = await instance.request({ path: `/push/${file}` });
        assert.equal(res.headers["content-type"], "image/png", file);
        assert.equal(res.headers["x-content-type-options"], "nosniff", file);
        assert.ok(res.bytes.equals(iconFile(file)), file);
      }
      const svg = await instance.request({ path: "/push/icon.svg" });
      assert.match(svg.headers["content-type"], /^image\/svg\+xml/);
      assert.ok(svg.bytes.equals(iconFile("icon.svg")));

      // iOS fetches icons without cookies or HTTP authentication, so its icon
      // is part of the page, and the policy of the page has to allow that.
      const index = await instance.request({ path: "/push/" });
      const embedded = index.text.match(/<link rel="apple-touch-icon" sizes="180x180" href="data:image\/png;base64,([A-Za-z0-9+/]+=*)">/);
      assert.ok(embedded, "the page carries the icon for the iOS home screen");
      assert.ok(Buffer.from(embedded[1], "base64").equals(iconFile("apple-touch-icon.png")));
      assert.equal(
        index.headers["content-security-policy"],
        "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'",
      );
    });

    await t.test("refuses what a foreign page can make a browser send", async () => {
      const body = JSON.stringify({ subscription: first, code: CODE });
      // An HTML form can only send these content types.
      assert.equal((await post(instance, "subscribe", body, { "Content-Type": "text/plain" })).status, 415);
      const form = `${encodeURIComponent(body.slice(0, -1))}%2C%22x%22%3A%22=%22%7D`;
      assert.equal((await post(instance, "subscribe", form, { "Content-Type": "application/x-www-form-urlencoded" })).status, 415);
      // A script of another site needs CORS for JSON, and says where it runs.
      assert.equal((await post(instance, "subscribe", body, { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" })).status, 403);
      assert.equal((await post(instance, "subscribe", body, { "Sec-Fetch-Site": "same-site" })).status, 403);
      assert.equal((await post(instance, "subscribe", body, { Origin: "https://evil.example" })).status, 403);
      assert.equal(instance.stored().length, 0);
    });

    await t.test("asks new devices for the registration code", async () => {
      const missing = await post(instance, "subscribe", { subscription: first });
      assert.equal(missing.status, 403);
      assert.deepEqual(missing.json(), { error: "registration code required", reason: "code-required" });
      const wrong = await post(instance, "subscribe", { subscription: first, code: "not-the-code" });
      assert.equal(wrong.status, 403);
      assert.equal(wrong.json().reason, "code-invalid");
      assert.equal(instance.stored().length, 0);

      // What the page sends: same-origin, with the code and a device name.
      const fromPage = { "Sec-Fetch-Site": "same-origin", Origin: `http://127.0.0.1:${instance.port}` };
      const added = await post(instance, "subscribe", { subscription: first, name: "Tablet", code: CODE }, fromPage);
      assert.equal(added.status, 201);
      // The answer tells the page under which name the device is listed.
      assert.deepEqual(added.json(), { ok: true, name: "Tablet" });
      // The refresh on the next visit carries neither the code nor the name.
      const appUrl = `http://127.0.0.1:${instance.port}/push/`;
      const refreshed = await post(instance, "subscribe", { subscription: first, appUrl }, fromPage);
      assert.equal(refreshed.status, 200);
      assert.deepEqual(refreshed.json(), { ok: true, name: "Tablet" });
      assert.deepEqual(
        instance.stored().map(({ endpoint, name, appUrl: storedAppUrl }) => ({ endpoint, name, appUrl: storedAppUrl })),
        [{ endpoint: first.endpoint, name: "Tablet", appUrl }],
      );
    });

    await t.test("the page of a device changes the name under which it is listed", async () => {
      const fromPage = { "Sec-Fetch-Site": "same-origin", Origin: `http://127.0.0.1:${instance.port}` };
      const renamed = await post(instance, "rename", { endpoint: first.endpoint, name: "  Tablet in the hall " }, fromPage);
      assert.equal(renamed.status, 200);
      assert.deepEqual(renamed.json(), { ok: true, name: "Tablet in the hall" });
      assert.equal(instance.stored()[0].name, "Tablet in the hall");
      // An empty name takes the name away.
      const unnamed = await post(instance, "rename", { endpoint: first.endpoint, name: "" }, fromPage);
      assert.deepEqual(unnamed.json(), { ok: true });
      assert.equal("name" in instance.stored()[0], false);
      assert.deepEqual((await post(instance, "rename", { endpoint: first.endpoint, name: "Tablet" }, fromPage)).json(), { ok: true, name: "Tablet" });

      // Only the device itself knows its endpoint. Anything else is no device of this server.
      const stranger = await post(instance, "rename", { endpoint: createSubscription().endpoint, name: "Mine now" }, fromPage);
      assert.equal(stranger.status, 404);
      assert.deepEqual(stranger.json(), { error: "device is not registered", reason: "not-registered" });
      const noEndpoint = await post(instance, "rename", { name: "Mine now" }, fromPage);
      assert.equal(noEndpoint.status, 400);
      assert.deepEqual(noEndpoint.json(), { error: "endpoint is missing" });
      const noName = await post(instance, "rename", { endpoint: first.endpoint, name: 5 }, fromPage);
      assert.equal(noName.status, 400);
      assert.deepEqual(noName.json(), { error: "name must be a string" });
      const oversized = await post(instance, "rename", { endpoint: first.endpoint, name: "x".repeat(9_000) }, fromPage);
      assert.equal(oversized.status, 413);
      assert.deepEqual(oversized.json(), { error: "request body too large" });

      // What a foreign page can make a browser send changes nothing.
      const body = JSON.stringify({ endpoint: first.endpoint, name: "Changed" });
      assert.equal((await post(instance, "rename", body, { "Content-Type": "text/plain" })).status, 415);
      assert.equal((await post(instance, "rename", body, { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" })).status, 403);
      assert.equal((await post(instance, "rename", body, { Origin: "https://evil.example" })).status, 403);
      assert.deepEqual(instance.stored().map((entry) => entry.name), ["Tablet"]);
    });

    await t.test("a test notification is only for a device that the server knows", async () => {
      // No test below reaches a push service: each is refused before that.
      const fromPage = { "Sec-Fetch-Site": "same-origin", Origin: `http://127.0.0.1:${instance.port}` };
      const stranger = await post(instance, "test", { endpoint: createSubscription().endpoint }, fromPage);
      assert.equal(stranger.status, 404);
      assert.deepEqual(stranger.json(), { error: "device is not registered", reason: "not-registered" });
      const noEndpoint = await post(instance, "test", {}, fromPage);
      assert.equal(noEndpoint.status, 400);
      assert.deepEqual(noEndpoint.json(), { error: "endpoint is missing" });
      assert.equal((await post(instance, "test", "[]", fromPage)).status, 400);

      const body = JSON.stringify({ endpoint: first.endpoint });
      assert.equal((await post(instance, "test", body, { "Content-Type": "text/plain" })).status, 415);
      assert.equal((await post(instance, "test", body, { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" })).status, 403);
      assert.equal((await post(instance, "test", body, { "Sec-Fetch-Site": "same-site" })).status, 403);
      assert.equal((await post(instance, "test", body, { Origin: "https://evil.example" })).status, 403);
    });

    await t.test("the messages of a device are for its own page only", async () => {
      const fromPage = { "Sec-Fetch-Site": "same-origin", Origin: `http://127.0.0.1:${instance.port}` };
      const body = { endpoint: first.endpoint, auth: first.keys.auth };
      const own = await post(instance, "messages", body, fromPage);
      assert.equal(own.status, 200);
      assert.deepEqual(own.json(), { ok: true, messages: [], badge: 0 });
      assert.equal(own.headers["cache-control"], "no-store");
      const stranger = await post(instance, "messages", { ...body, endpoint: createSubscription().endpoint }, fromPage);
      assert.equal(stranger.status, 404);
      assert.deepEqual(stranger.json(), { error: "device is not registered", reason: "not-registered" });
      assert.equal((await post(instance, "messages", "[]", fromPage)).status, 400);
      assert.equal((await post(instance, "messages", JSON.stringify(body), { "Content-Type": "text/plain" })).status, 415);
      assert.equal((await post(instance, "messages", body, { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" })).status, 403);
      assert.equal((await post(instance, "messages", body, { Origin: "https://evil.example" })).status, 403);
    });

    await t.test("answers oversized and malformed bodies without dropping the connection", async () => {
      for (const size of [9_000, 300_000]) {
        const res = await post(instance, "subscribe", { subscription: createSubscription(), code: CODE, padding: "x".repeat(size) });
        assert.equal(res.status, 413, String(size));
        assert.deepEqual(res.json(), { error: "request body too large" });
      }
      assert.equal((await post(instance, "subscribe", '{"subscription":')).status, 400);
      assert.equal(instance.stored().length, 1);
    });

    await t.test("limits new registrations per hour", async () => {
      assert.equal((await post(instance, "subscribe", { subscription: createSubscription(), code: CODE })).status, 201);
      assert.equal((await post(instance, "subscribe", { subscription: createSubscription(), code: CODE })).status, 201);
      const refused = await post(instance, "subscribe", { subscription: createSubscription(), code: CODE });
      assert.equal(refused.status, 429);
      assert.equal(refused.json().reason, "rate-limited");
      assert.ok(Number(refused.headers["retry-after"]) > 0);
      // Known devices are not affected.
      assert.equal((await post(instance, "subscribe", { subscription: first })).status, 200);
      assert.equal(instance.stored().length, 3);
    });

    await t.test("unsubscribes only with JSON from the page", async () => {
      assert.equal((await post(instance, "unsubscribe", JSON.stringify({ endpoint: first.endpoint }), { "Content-Type": "text/plain" })).status, 415);
      assert.equal((await post(instance, "unsubscribe", { endpoint: first.endpoint }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
      assert.equal(instance.stored().length, 3);
      assert.equal((await post(instance, "unsubscribe", { endpoint: first.endpoint })).status, 200);
      assert.equal(instance.stored().length, 2);
    });

    // The device list of the editor. Its routes belong to the editor API.
    const devicesPath = `${variant.adminRoot}/webpush-admin/cfg1/devices`;
    /** What a button of the device list sends; `body` undefined sends no body at all. */
    const act = (id, action, body = {}, headers = {}) => instance.request({
      method: "POST",
      path: `${devicesPath}/${id}/${action}`,
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

    await t.test("the device list shows the devices without keys or endpoints", async () => {
      const res = await instance.request({ path: devicesPath });
      assert.equal(res.status, 200);
      assert.equal(res.headers["cache-control"], "no-store");
      const { devices, maxSubscriptions } = res.json();
      assert.equal(maxSubscriptions, 20);
      const stored = instance.stored();
      assert.equal(stored.length, 2);
      assert.deepEqual(devices.map((device) => device.id), stored.map((entry) => entry.id));
      for (const [index, device] of devices.entries()) {
        assert.match(device.id, /^[0-9a-f]{16}$/);
        assert.deepEqual(Object.keys(device).sort(), ["blocked", "createdAt", "endpointHost", "failures", "id", "updatedAt"]);
        assert.equal(device.endpointHost, "fcm.googleapis.com");
        assert.equal(res.text.includes(new URL(stored[index].endpoint).pathname), false);
        assert.equal(res.text.includes(stored[index].keys.auth), false);
        assert.equal(res.text.includes(stored[index].keys.p256dh), false);
      }

      assert.equal((await instance.request({ path: `${variant.adminRoot}/webpush-admin/missing/devices` })).status, 404);
      // The id of any other node gives no list.
      assert.equal((await instance.request({ path: `${variant.adminRoot}/webpush-admin/sub1/devices` })).status, 404);
      if (variant.adminRoot) {
        // Away from the editor API there is no such route.
        assert.equal((await instance.request({ path: "/webpush-admin/cfg1/devices" })).status, 404);
      }
    });

    await t.test("the device list renames, blocks and removes devices", async () => {
      const [kept, removed] = instance.stored();
      // The parser of the editor API has read this body before the route sees it.
      const renamed = await act(kept.id, "rename", { name: " Kitchen tablet " });
      assert.equal(renamed.status, 200);
      assert.equal(renamed.json().device.name, "Kitchen tablet");
      assert.equal(instance.stored()[0].name, "Kitchen tablet");
      const noName = await act(kept.id, "rename", { name: 5 });
      assert.equal(noName.status, 400);
      assert.deepEqual(noName.json(), { error: "name must be a string" });
      const oversized = await act(kept.id, "rename", { name: "x".repeat(9_000) });
      assert.equal(oversized.status, 413);
      assert.deepEqual(oversized.json(), { error: "request body too large" });
      assert.equal(instance.stored()[0].name, "Kitchen tablet");

      // Without a body, as from the command line.
      const blocked = await instance.request({ method: "POST", path: `${devicesPath}/${kept.id}/block`, headers: { "Content-Type": "application/json" } });
      assert.equal(blocked.status, 200);
      assert.equal(blocked.json().device.blocked, true);
      assert.equal(instance.stored()[0].blocked, true);

      // The page of the blocked device learns it on its next visit, and no test reaches it.
      const visit = await post(instance, "subscribe", { subscription: { endpoint: kept.endpoint, keys: kept.keys } });
      assert.equal(visit.status, 403);
      assert.deepEqual(visit.json(), { error: "device is blocked", reason: "blocked" });
      const tested = await act(kept.id, "test");
      assert.equal(tested.status, 409);
      assert.deepEqual(tested.json(), { error: "device is blocked" });
      // The page of the device gets no test either, and the name stays as it was blocked.
      for (const route of ["test", "rename"]) {
        const refused = await post(instance, route, { endpoint: kept.endpoint, name: "Free again" });
        assert.equal(refused.status, 403, route);
        assert.deepEqual(refused.json(), { error: "device is blocked", reason: "blocked" }, route);
      }
      assert.equal(instance.stored()[0].name, "Kitchen tablet");

      const gone = await act(removed.id, "remove");
      assert.equal(gone.status, 200);
      assert.equal(gone.json().removed.id, removed.id);
      assert.deepEqual(instance.stored().map((entry) => entry.id), [kept.id]);
      assert.equal((await act(removed.id, "remove")).status, 404);
      assert.equal((await act(kept.id, "destroy")).status, 404);
      assert.equal((await act("not-an-id", "block")).status, 404);
      assert.equal((await instance.request({ method: "POST", path: `${variant.adminRoot}/webpush-admin/sub1/devices/${kept.id}/remove`, headers: { "Content-Type": "application/json" }, body: "{}" })).status, 404);
      assert.equal(instance.stored().length, 1);
    });

    await t.test("the device list refuses what a foreign page can make a browser send", async () => {
      const [{ id }] = instance.stored();
      const before = JSON.stringify(instance.stored());
      // An HTML form cannot send JSON.
      assert.equal((await act(id, "rename", JSON.stringify({ name: "Changed" }), { "Content-Type": "text/plain" })).status, 415);
      assert.equal((await act(id, "remove", "x=1", { "Content-Type": "application/x-www-form-urlencoded" })).status, 415);
      // A script of another site says where it runs.
      const crossSite = await act(id, "remove", {}, { "Sec-Fetch-Site": "cross-site" });
      assert.equal(crossSite.status, 403);
      assert.deepEqual(crossSite.json(), { error: "cross-site request rejected" });
      assert.equal((await act(id, "unblock", {}, { "Sec-Fetch-Site": "same-site" })).status, 403);
      // Newer Node-RED versions refuse a foreign Origin themselves, older ones leave it to the route.
      assert.equal((await act(id, "remove", {}, { Origin: "https://evil.example" })).status, 403);
      assert.equal(JSON.stringify(instance.stored()), before);

      // What the editor sends.
      const fromEditor = { "Sec-Fetch-Site": "same-origin", Origin: `http://127.0.0.1:${instance.port}` };
      const unblocked = await act(id, "unblock", {}, fromEditor);
      assert.equal(unblocked.status, 200);
      assert.equal(unblocked.json().device.blocked, false);
      assert.equal("blocked" in instance.stored()[0], false);
    });

    await t.test("the devices node and the send node work on the same devices in a flow", async () => {
      const [{ id }] = instance.stored();
      const list = await flow(instance, "devices");
      assert.equal(list.status, 200);
      assert.deepEqual(
        list.json().map((device) => ({ id: device.id, name: device.name, blocked: device.blocked })),
        [{ id, name: "Kitchen tablet", blocked: false }],
      );
      assert.equal(list.text.includes(new URL(instance.stored()[0].endpoint).pathname), false);

      const blocked = await flow(instance, "devices", { action: "block", devices: "kitchen tablet" });
      assert.equal(blocked.status, 200);
      assert.deepEqual(blocked.json().map((device) => device.blocked), [true]);
      assert.equal(instance.stored()[0].blocked, true);

      // The send node sends nothing to a blocked device and says why.
      const refused = await flow(instance, "send", { devices: ["Kitchen tablet", "Nobody"] });
      assert.deepEqual(refused.json(), { sent: 0, failed: 0, expired: [], results: [], error: "all matching devices are blocked", unknown: ["Nobody"] });
      const unknown = await flow(instance, "send", { devices: "Nobody" });
      assert.deepEqual(unknown.json(), { sent: 0, failed: 0, expired: [], results: [], error: "no device matches", unknown: ["Nobody"] });
      const nobody = await flow(instance, "send", { devices: [] });
      assert.equal(nobody.json().error, "msg.devices names no device");

      // An error of the devices node ends the message, and a Catch node gets it.
      const invalid = await flow(instance, "devices", { action: "remove", devices: [] });
      assert.equal(invalid.status, 422);
      assert.equal(invalid.text, "msg.devices names no device");
      const noAction = await flow(instance, "devices", { action: "explode", devices: "Kitchen tablet" });
      assert.equal(noAction.status, 422);
      assert.equal(noAction.text, "msg.action must be list, remove, block or unblock");
      assert.equal(instance.stored().length, 1);

      const unblocked = await flow(instance, "devices", { action: "unblock", devices: [{ id }] });
      assert.deepEqual(unblocked.json().map((device) => device.blocked), [false]);
      const removed = await flow(instance, "devices", { action: "remove", devices: [id, "Nobody"] });
      assert.deepEqual(removed.json().map((device) => device.id), [id]);
      assert.equal(instance.stored().length, 0);
      assert.deepEqual((await flow(instance, "devices")).json(), []);
    });

    await t.test("the editor gets the script for the QR code of the subscribe dialog", async () => {
      // The dialog asks for it relative to the address of the editor.
      const res = await instance.request({ path: `${variant.adminRoot}/${QR_SCRIPT}` });
      assert.equal(res.status, 200);
      assert.match(res.headers["content-type"], /javascript/);
      assert.ok(res.bytes.equals(fs.readFileSync(path.join(__dirname, "..", "..", "resources", "qr.js"))));
      // What arrived is the encoder, as a browser would run it.
      const browser = { self: {} };
      vm.runInNewContext(res.text, browser);
      const code = browser.self.WebPushQr.encode(`https://nodered.example/push/`);
      assert.equal(code.size, 17 + 4 * code.version);
      assert.equal(code.modules.length, code.size);
    });

    await t.test("keeps the registration code, the private key and the endpoints out of the log", async () => {
      const output = await instance.waitForOutput(/limit of 3 new subscriptions per hour reached/);
      assert.equal(output.includes(CODE), false);
      assert.equal(output.includes(instance.keys.privateKey), false);
      assert.equal(output.includes(new URL(first.endpoint).pathname), false);
      assert.doesNotMatch(output, /\[error\]/);
    });
  });
}

test("real Node-RED: the device list follows the permissions of the editor", { skip, timeout: 120_000 }, async (t) => {
  const instance = await startNodeRed({ redJs, extraSettings: ADMIN_AUTH });
  t.after(() => instance.stop());

  // The subscribe page is no part of the editor and needs no login.
  assert.equal((await post(instance, "subscribe", { subscription: createSubscription(), name: "Phone" })).status, 201);
  const [{ id }] = instance.stored();

  const admin = (route, token, method = "GET") => instance.request({
    method,
    path: `/webpush-admin/cfg1/${route}`,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: method === "POST" ? "{}" : undefined,
  });
  const untouched = () => assert.deepEqual(
    instance.stored().map((entry) => ({ name: entry.name, blocked: entry.blocked })),
    [{ name: "Phone", blocked: undefined }],
  );

  // Without a login there is nothing, not even the list.
  for (const token of [undefined, "unknown-token"]) {
    const list = await admin("devices", token);
    assert.equal(list.status, 401, String(token));
    assert.equal(list.text.includes("Phone"), false);
    assert.equal((await admin(`devices/${id}/remove`, token, "POST")).status, 401, String(token));
  }
  untouched();

  // A user who may only read sees the list and cannot change it.
  const list = await admin("devices", "read-only-token");
  assert.equal(list.status, 200);
  assert.deepEqual(list.json().devices.map((device) => device.name), ["Phone"]);
  for (const action of ["rename", "block", "unblock", "remove", "test"]) {
    assert.equal((await admin(`devices/${id}/${action}`, "read-only-token", "POST")).status, 401, action);
  }
  untouched();

  const blocked = await admin(`devices/${id}/block`, "full-access-token", "POST");
  assert.equal(blocked.status, 200);
  assert.equal(instance.stored()[0].blocked, true);
  assert.equal((await admin(`devices/${id}/remove`, "full-access-token", "POST")).status, 200);
  assert.equal(instance.stored().length, 0);

  // A browser fetches a script without the token of the editor. The file for
  // the QR code holds nothing of this installation, so it needs no login.
  const script = await instance.request({ path: `/${QR_SCRIPT}` });
  assert.equal(script.status, 200);
  assert.match(script.text, /WebPushQr/);
});

test("real Node-RED: a page with the automatic language follows the browser", { skip, timeout: 120_000 }, async (t) => {
  const instance = await startNodeRed({ redJs, language: "auto" });
  t.after(() => instance.stop());

  const pageFor = (header) => instance.request({ path: "/push/", headers: header === undefined ? {} : { "Accept-Language": header } });
  for (const [header, language] of [
    ["de-DE,de;q=0.9,en;q=0.8", "de"],
    ["de-AT", "de"],
    ["en-US,en;q=0.9,de;q=0.8", "en"],
    ["fr-FR,fr;q=0.9,de;q=0.5", "de"],
    ["fr-FR,fr;q=0.9", "en"],
    ["de;q=0,en", "en"],
    [undefined, "en"],
  ]) {
    const page = await pageFor(header);
    assert.equal(page.status, 200, String(header));
    assert.ok(page.text.includes(`<html lang="${language}">`), `${header}: ${language}`);
    // A cache between the device and Node-RED must not hand one language to every browser.
    assert.equal(page.headers.vary, "Accept-Language", String(header));
  }
  const german = (await pageFor("de")).text;
  assert.ok(german.includes("Hier lässt sich einstellen, ob dieses Gerät Benachrichtigungen von „Workshop &amp; Garden Alerts“ erhält."));
  assert.ok(german.includes(">Benachrichtigungen aktivieren</button>"));
  const english = (await pageFor("en")).text;
  assert.ok(english.includes("Here you choose whether this device receives notifications from “Workshop &amp; Garden Alerts”."));
  // The script and the service worker are the same for every language.
  assert.equal((await instance.request({ path: "/push/app.js", headers: { "Accept-Language": "de" } })).headers.vary, undefined);
  assert.doesNotMatch(instance.output(), /\[error\]/);
});

const CONTEXT_STORES = [
  { name: "the context is kept in memory", extraSettings: "" },
  { name: "the context is kept in files and read with a callback only", extraSettings: FILE_CONTEXT },
];

for (const store of CONTEXT_STORES) {
  test(`real Node-RED: the send node reads title, click URL and icon where its fields name them, ${store.name}`, { skip, timeout: 120_000 }, async (t) => {
    const instance = await startNodeRed({ redJs, extraSettings: store.extraSettings });
    t.after(() => instance.stop());

    // No device has subscribed, so nothing is sent. A message gets as far as
    // the choice of devices only when its notification could be built.
    const built = { sent: 0, failed: 0, expired: [], results: [], error: "no device matches", unknown: ["Nobody"] };
    const refused = (error) => ({ sent: 0, failed: 0, expired: [], results: [], error });
    const send = async (body) => (await flow(instance, "send-sourced", { devices: "Nobody", ...body })).json();

    // Title from msg.heading, click URL from flow.pushUrl, icon from the
    // environment variable WEB_PUSH_TEST_ICON of the tab.
    assert.deepEqual(await send({ heading: "From the message", url: "https://nodered.example/ui/" }), built);
    // A path is enough: it belongs to the server that each device registered with.
    assert.deepEqual(await send({ heading: "From the message", url: "/dashboard" }), built);
    // What the message brings is read for each message.
    assert.deepEqual(await send({ heading: { text: "no text" }, url: "https://nodered.example/ui/" }), refused("notification title must be a string"));
    assert.deepEqual(await send({ url: "https://nodered.example/ui/" }), refused("notification title is missing"));
    // So is the context: the flow stored this value a moment before.
    assert.deepEqual(await send({ heading: "From the message", url: "not an address" }), refused("notification url must be an absolute URL or a path such as /dashboard"));
    // A context value that is not set is no click URL, and the page of each device takes its place.
    assert.deepEqual(await send({ heading: "From the message" }), built);

    // The environment variable is read too: this one holds no address.
    const badIcon = await flow(instance, "send-bad-env", { devices: "Nobody" });
    assert.deepEqual(badIcon.json(), refused("notification icon must be an absolute URL"));

    // A node of an older flow has no kinds of source: its fields are texts.
    assert.deepEqual((await flow(instance, "send", { devices: "Nobody" })).json(), built);
    assert.doesNotMatch(instance.output(), /\[error\]/);
  });
}

test("real Node-RED: a store file that is no store is set aside", { skip, timeout: 120_000 }, async (t) => {
  // A file that was cut off, for example by a full disk.
  const content = '{"version":1,"subscriptions":[{"endpoint":"https://fcm.googleapis.com/fcm/send/cut-off';
  const instance = await startNodeRed({ redJs, storeFile: content });
  t.after(() => instance.stop());

  // Devices can subscribe again without a restart or a deploy.
  const added = await post(instance, "subscribe", { subscription: createSubscription(), name: "Phone" });
  assert.equal(added.status, 201);
  assert.deepEqual(instance.stored().map((entry) => entry.name), ["Phone"]);

  const folder = path.dirname(instance.storePath);
  const files = fs.readdirSync(folder).sort();
  assert.equal(files.length, 2, files.join(", "));
  assert.equal(files[0], "cfg1.json");
  assert.match(files[1], /^cfg1\.json\.broken-\d{8}T\d{9}Z$/);
  assert.equal(fs.readFileSync(path.join(folder, files[1]), "utf8"), content);

  const output = await instance.waitForOutput(/subscription store cfg1\.json was not readable as a store/);
  assert.match(output, /\[warn\] .*subscription store cfg1\.json was not readable as a store and was moved to cfg1\.json\.broken-\d{8}T\d{9}Z; /);
  assert.equal(output.includes("cut-off"), false);
});

test("real Node-RED: the editor gets the texts and the help of the nodes in its language", { skip, timeout: 120_000 }, async (t) => {
  const instance = await startNodeRed({ redJs });
  t.after(() => instance.stop());

  // Node-RED names the namespace of a catalog after the package and the node
  // set, and finds the files by the name of the node file: both have to fit.
  const packageName = "@compeso/node-red-contrib-web-push";
  const sets = [
    { type: "web-push config", file: "web-push-config" },
    { type: "web-push subscribe", file: "web-push-subscribe" },
    { type: "web-push send", file: "web-push-send" },
    { type: "web-push devices", file: "web-push-devices" },
  ];
  const localeFile = (language, file) => fs.readFileSync(path.join(__dirname, "..", "..", "nodes", "locales", language, file), "utf8");

  // The editor asks for the catalogs with the language in the address.
  for (const [asked, served] of [["de", "de"], ["de-DE", "de"], ["en-US", "en-US"]]) {
    const answer = await instance.request({ path: `/nodes/messages?lng=${asked}`, headers: { Accept: "application/json" } });
    assert.equal(answer.status, 200, asked);
    const catalogs = answer.json();
    for (const set of sets) {
      assert.deepEqual(catalogs[`${packageName}/${set.type}`], JSON.parse(localeFile(served, `${set.file}.json`)), `${asked}: ${set.type}`);
    }
  }

  // It asks for the node files, which carry the help, with the language in a
  // header. A language without files of its own gets the English help.
  for (const [asked, served] of [["de", "de"], ["de-DE", "de"], ["en-US", "en-US"], ["fr", "en-US"]]) {
    const answer = await instance.request({ path: "/nodes", headers: { Accept: "text/html", "Accept-Language": asked } });
    assert.equal(answer.status, 200, asked);
    for (const set of sets) {
      assert.ok(answer.text.includes(`data-template-name="${set.type}"`), `${asked}: dialog of ${set.type}`);
      assert.equal(answer.text.split(`data-help-name="${set.type}"`).length - 1, 1, `${asked}: one help for ${set.type}`);
      assert.ok(answer.text.includes(localeFile(served, `${set.file}.html`).trim()), `${asked}: help of ${set.type}`);
    }
  }

  assert.doesNotMatch(instance.output(), /\[error\]/);
});

test("real Node-RED: the app is served below httpNodeRoot, at the address that the dialog shows", { skip, timeout: 120_000 }, async (t) => {
  const instance = await startNodeRed({ redJs, httpNodeRoot: "/api" });
  t.after(() => instance.stop());

  for (const route of GET_ROUTES) {
    assert.equal((await instance.request({ path: `/api${route}` })).status, 200, route);
    assert.equal((await instance.request({ path: route })).status, 404, route);
  }
  // The page names its files without a path, so they are found below any root.
  const page = (await instance.request({ path: "/api/push/" })).text;
  assert.match(page, /<link rel="manifest" href="manifest\.webmanifest"/);
  assert.match(page, /<script src="app\.js"/);
  const manifest = JSON.parse((await instance.request({ path: "/api/push/manifest.webmanifest" })).text);
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");

  const subscription = createSubscription();
  const added = await instance.request({
    method: "POST",
    path: "/api/push/subscribe",
    headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ subscription, appUrl: `http://127.0.0.1:${instance.port}/api/push/` }),
  });
  assert.equal(added.status, 201);
  assert.deepEqual(instance.stored().map(({ endpoint }) => endpoint), [subscription.endpoint]);

  // The dialog of the subscribe node shows "https://<address>" + this setting
  // of the editor + the path of the node + "/".
  const settings = (await instance.request({ path: "/settings", headers: { Accept: "application/json" } })).json();
  assert.equal(`${settings.httpNodeRoot.replace(/\/+$/, "")}/push/`, "/api/push/");
  assert.doesNotMatch(instance.output(), /\[error\]/);
});

// Paths that a page cannot have, because Node-RED itself answers at least one
// of its addresses, and paths that are free. Which is which follows from
// lib/http-routes.js, and the test compares that with the answers of the
// installed version.
const PATHS_OF_THE_EDITOR = [
  "flows", "Flows", "flows/state", "flow", "flow/x", "nodes", "nodes/x", "nodes/x/y", "nodes/messages", "plugins", "plugins/messages",
  "settings", "settings/user", "settings/user/keys", "diagnostics", "context/global", "context/flow", "context/flow/x", "context/node",
  "auth/login", "icons", "icons/x", "icons/x/y", "resources/x", "resources/x/y", "theme", "projects", "projects/x", "locales", "locales/x",
  "library/x", "library/x/y", "credentials/x",
];
const FREE_PATHS = [
  "flowsheet", "settings/x", "auth", "context", "resources", "theme/x", "library", "credentials", "my/flows", "web-push", "webpush-admin",
  "ui", "dashboard", "red", "vendor", "types",
];

for (const adminRoot of ["", "/admin"]) {
  test(`real Node-RED: the paths that the editor answers itself are known, editor at "${adminRoot || "/"}"`, { skip, timeout: 120_000 }, async (t) => {
    const instance = await startNodeRed({ redJs, extraSettings: adminRoot ? `httpAdminRoot: "${adminRoot}",` : "" });
    t.after(() => instance.stop());
    const RED = { settings: adminRoot ? { httpAdminRoot: adminRoot } : {} };

    for (const root of new Set(["", adminRoot])) {
      const answered = [];
      const known = [];
      for (const name of [...PATHS_OF_THE_EDITOR, ...FREE_PATHS]) {
        // The addresses of a page: with and without the slash, and its files.
        const addresses = [`${root}/${name}`, ...GET_ROUTES.map((route) => `${root}/${name}${route.slice("/push".length)}`)];
        const answers = await Promise.all(addresses.map((address) => instance.request({ path: address, headers: { Accept: "text/html" } })));
        // What nobody answers ends in the 404 page of Express. For the folders
        // of its own files, such as "/red", Node-RED adds the slash at the end,
        // and that leads to the page.
        const isFree = ({ status, text, headers }, index) => (status === 404 && text.includes("Cannot GET"))
          || (status === 301 && headers.location === `${addresses[index]}/`);
        if (!answers.every(isFree)) {
          answered.push(name);
        }
        if (addresses.some((address) => isAnsweredByEditor(RED, "get", address))) {
          known.push(name);
        }
      }
      assert.deepEqual(known, answered, `below "${root}/"`);
      assert.deepEqual(answered, root === adminRoot ? PATHS_OF_THE_EDITOR : [], `below "${root}/"`);
    }
  });
}

test("real Node-RED: a page whose path is in use says so, and answers once the path is free", { skip, timeout: 120_000 }, async (t) => {
  const node = (id, type, properties, wires = [[]]) => ({ id, type, z: "tab1", name: "", x: 600, y: 80, ...properties, wires });
  const page = (id, pagePath, title) => node(id, "web-push subscribe", { config: "cfg1", path: pagePath, title, language: "en", maxNewPerHour: 10 });
  const httpIn = (id, url) => node(id, "http in", { url, method: "get", upload: false, swaggerDoc: "" }, [["out"]]);
  const instance = await startNodeRed({
    redJs,
    moreNodes: [
      // "sub1" of the helper serves "/push" already.
      page("second", "/Push", "Second page"),
      // The route of this node has the very path of the page. When it closes, Node-RED drops both.
      httpIn("in-hall", "/hall/"),
      httpIn("in-between", "/between"),
      page("hall", "/hall", "Hall page"),
      page("editor", "/flows", "Page behind the editor"),
      page("free", "/free", "Free page"),
      // A route with a parameter that covers the page as well.
      httpIn("in-any", "/any/:room"),
      page("any", "/any/kitchen", "Kitchen page"),
    ],
  });
  t.after(() => instance.stop());

  const PAGES = ["sub1", "second", "hall", "editor", "free", "any"];
  /** Waits until the pages show these texts as their status. */
  const statusBecomes = async (expected) => {
    const until = Date.now() + 10_000;
    for (;;) {
      const all = (await flow(instance, "status")).json();
      const shown = Object.fromEntries(PAGES.filter((id) => id in expected).map((id) => [id, all[id]]));
      if (Date.now() > until || JSON.stringify(shown) === JSON.stringify(expected)) {
        assert.deepEqual(shown, expected);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const titleOf = async (requestPath) => {
    const answer = await instance.request({ path: requestPath });
    return /<title>([^<]*)<\/title>/.exec(answer.text)?.[1];
  };
  const IN_USE = "path already in use";
  const FREE = "0 subscribed";

  await statusBecomes({ sub1: FREE, second: IN_USE, hall: IN_USE, editor: IN_USE, free: FREE, any: IN_USE });
  assert.equal(await titleOf("/push/"), "Workshop &amp; Garden Alerts");
  assert.equal(await titleOf("/free/"), "Free page");
  const output = await instance.waitForOutput(/path \/any\/kitchen/);
  const suffix = ", which answers first: choose another path for this page";
  const lines = output.split("\n").filter((line) => line.includes("[error]"));
  for (const problem of [
    "path /Push/ is already in use by the web-push subscribe node sub1",
    "path /hall/ is already in use by the http in node in-hall",
    "path /flows belongs to the Node-RED editor",
    "path /any/kitchen/ is already in use by the http in node in-any",
  ]) {
    assert.equal(lines.filter((line) => line.endsWith(`${problem}${suffix}`)).length, 1, problem);
  }
  assert.equal(lines.length, 4, output);

  // The first page and the HTTP In nodes go. Whoever waited answers now,
  // also the page whose own route Node-RED dropped along with "in-hall".
  const gone = ["sub1", "in-hall", "in-any"];
  await instance.deploy((nodes) => nodes.filter(({ id }) => !gone.includes(id)));
  await statusBecomes({ second: FREE, hall: FREE, editor: IN_USE, free: FREE, any: FREE });
  assert.equal(await titleOf("/push/"), "Second page");
  assert.equal(await titleOf("/hall/"), "Hall page");
  assert.equal(await titleOf("/any/kitchen/"), "Kitchen page");
  assert.equal(await titleOf("/free/"), "Free page");
  // Every page still takes subscriptions, and the problem that stayed is not logged again.
  const subscribed = await instance.request({
    method: "POST",
    path: "/hall/subscribe",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: createSubscription() }),
  });
  assert.equal(subscribed.status, 201);
  assert.equal(instance.output().split("\n").filter((line) => line.includes("[error]")).length, 4);
});

test("real Node-RED: a push service that the config node names is accepted, any other is refused", { skip, timeout: 120_000 }, async (t) => {
  const instance = await startNodeRed({
    redJs,
    config: { pushServices: "push.example.com:8443", allowAnyEndpoint: true },
  });
  t.after(() => instance.stop());

  const own = createSubscription("push.example.com:8443");
  assert.equal((await post(instance, "subscribe", { subscription: own })).status, 201);
  const other = await post(instance, "subscribe", { subscription: createSubscription("push.example.com") });
  assert.equal(other.status, 400);
  assert.deepEqual(other.json(), { error: "subscription endpoint is not a known push service", reason: "unknown-push-service" });
  assert.deepEqual(instance.stored().map(({ endpoint }) => endpoint), [own.endpoint]);

  const output = await instance.waitForOutput(/refused a subscription/);
  assert.match(output, /\[warn\] .*refused a subscription of an unknown push service: push\.example\.com\n/);
  // The switch of older versions opens nothing any more, and the log says so.
  assert.match(output, /\[warn\] .*push services: only the ones named in the config node are allowed now/);
  assert.doesNotMatch(output, /\[error\]/);
});

test("real Node-RED: the last messages of each device survive a deploy, until the config node wants none", { skip, timeout: 120_000 }, async (t) => {
  const certificate = createCertificate();
  t.after(() => certificate.remove());
  const pushService = await startPushService(certificate);
  t.after(() => pushService.stop());
  // No "historySize", as in a config node of an older version.
  const instance = await startNodeRed({ redJs, config: { pushServices: pushService.host }, env: { NODE_EXTRA_CA_CERTS: certificate.certFile } });
  t.after(() => instance.stop());
  const historyFile = instance.storePath.replace(/\.json$/, ".messages.json");
  const deployWith = (historySize) => instance.deploy((nodes) => nodes.map((node) => (node.id === "cfg1" ? { ...node, historySize } : node)));

  const devices = { Tablet: pushService.subscribe(), Phone: pushService.subscribe() };
  for (const [name, { endpoint, keys }] of Object.entries(devices)) {
    assert.equal((await post(instance, "subscribe", { subscription: { endpoint, keys }, name })).status, 201);
  }
  const messagesOf = async (name) => (await post(instance, "messages", { endpoint: devices[name].endpoint, auth: devices[name].keys.auth })).json().messages;
  /** Waits until the page answers again after a deploy with as many messages as expected. */
  const titlesBecome = async (name, expected) => {
    const until = Date.now() + 10_000;
    for (;;) {
      const titles = (await messagesOf(name).catch(() => undefined))?.map(({ title }) => title);
      if (Date.now() > until || JSON.stringify(titles) === JSON.stringify(expected)) {
        assert.deepEqual(titles, expected);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  // The number for the icon of the app in each message, as the device decrypts it.
  const badgesOf = (name) => devices[name].received().map((message) => message.app_badge);

  const send = async (names, heading) => {
    const { sent } = (await flow(instance, "send-sourced", { devices: names, heading, url: "/dashboard" })).json();
    assert.equal(sent, names.length);
  };
  await send(["Tablet", "Phone"], "Doorbell");
  await send(["Tablet"], "Laundry");
  await send(["Tablet"], "Water");
  assert.deepEqual([badgesOf("Tablet"), badgesOf("Phone")], [["1", "2", "3"], ["1"]]);
  const [newest] = await messagesOf("Tablet");
  assert.deepEqual({ title: newest.title, body: newest.body, url: newest.url }, { title: "Water", body: "Sent by the test flow", url: "/dashboard" });
  assert.ok(Math.abs(Date.parse(newest.at) - Date.now()) < 60_000);
  await titlesBecome("Tablet", ["Water", "Laundry", "Doorbell"]);
  await titlesBecome("Phone", ["Doorbell"]);

  // A tap opens the click URL at once where the node says so, and the list where the message asks for it.
  const page = "https://nodered.example/push/";
  const hall = pushService.subscribe();
  assert.equal((await post(instance, "subscribe", { subscription: { endpoint: hall.endpoint, keys: hall.keys }, name: "Hall", appUrl: page })).status, 201);
  const sendDirect = async (payload) => (await flow(instance, "send-direct", { devices: ["Hall"], ...payload })).json();
  for (const [title, tapOpens, navigate] of [["Direct", undefined, "https://nodered.example/dashboard"], ["Listed", "list", page]]) {
    assert.equal((await sendDirect({ title, tapOpens })).sent, 1);
    assert.equal(hall.received().at(-1).notification.navigate, navigate);
  }
  assert.equal((await sendDirect({ title: "Wrong", tapOpens: "page" })).error, "notification tapOpens must be list or url");
  // Both are in the list and lead to the click URL there.
  assert.deepEqual(hall.received().map((message) => message.app_badge), ["1", "2"]);
  const kept = (await post(instance, "messages", { endpoint: hall.endpoint, auth: hall.keys.auth })).json().messages;
  assert.deepEqual(kept.map(({ title, url }) => [title, url]), [["Listed", "/dashboard"], ["Direct", "/dashboard"]]);

  // One device deletes a message, the others keep theirs.
  const { id } = (await messagesOf("Tablet")).at(-1);
  const deleted = await post(instance, "delete-message", { endpoint: devices.Tablet.endpoint, auth: devices.Tablet.keys.auth, id });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json(), { ok: true });
  await titlesBecome("Tablet", ["Water", "Laundry"]);
  await titlesBecome("Phone", ["Doorbell"]);
  // The device has looked at its list, so the count starts anew.
  await send(["Tablet"], "Dryer");
  assert.equal(badgesOf("Tablet").at(-1), "1");

  // The node that takes over reads what the one before has written when it closed.
  await deployWith("2");
  await titlesBecome("Phone", ["Doorbell"]);
  // Two at the same time count for each other.
  await Promise.all([send(["Phone"], "Left"), send(["Phone"], "Right")]);
  assert.deepEqual(badgesOf("Phone").slice(1).sort(), ["1", "2"]);
  await send(["Tablet"], "Kettle");
  assert.equal(badgesOf("Tablet").at(-1), "2");
  await titlesBecome("Tablet", ["Kettle", "Dryer"]);
  assert.equal(fs.statSync(historyFile).mode & 0o777, 0o600);
  const text = fs.readFileSync(historyFile, "utf8");
  for (const { endpoint, keys } of Object.values(devices)) {
    assert.equal(text.includes(new URL(endpoint).pathname), false);
    assert.equal(text.includes(keys.auth), false);
  }

  assert.match((await instance.request({ path: "/push/" })).text, /"history":true/);
  await deployWith("0");
  await titlesBecome("Tablet", []);
  assert.match((await instance.request({ path: "/push/" })).text, /"history":false/);
  assert.equal(fs.existsSync(historyFile), false);
  await send(["Tablet"], "Unseen");
  assert.deepEqual(await messagesOf("Tablet"), []);
  assert.equal(badgesOf("Tablet").at(-1), undefined);
  assert.doesNotMatch(instance.output(), /\[error\]|message history/);
  assert.equal(instance.output().includes("Doorbell"), false);
});
