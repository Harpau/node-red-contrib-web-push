"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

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
      for (const route of ["subscribe", "unsubscribe"]) {
        const blocked = await post(instance, route, { subscription: first, code: CODE, endpoint: first.endpoint }, { "X-Test-Block": "1" });
        assert.equal(blocked.status, 418, route);
      }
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
      assert.deepEqual(added.json(), { ok: true });
      // The refresh on the next visit carries neither the code nor the name.
      const appUrl = `http://127.0.0.1:${instance.port}/push/`;
      assert.equal((await post(instance, "subscribe", { subscription: first, appUrl }, fromPage)).status, 200);
      assert.deepEqual(
        instance.stored().map(({ endpoint, name, appUrl: storedAppUrl }) => ({ endpoint, name, appUrl: storedAppUrl })),
        [{ endpoint: first.endpoint, name: "Tablet", appUrl }],
      );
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
});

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
