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
  { name: "editor and HTTP nodes on the same root path", extraSettings: MIDDLEWARE },
  // Here nothing parses the body before the subscribe node does.
  { name: "editor below its own root path", extraSettings: `${MIDDLEWARE}\n  httpAdminRoot: "/admin",` },
];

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

    await t.test("keeps the registration code and the private key out of the log", async () => {
      const output = await instance.waitForOutput(/limit of 3 new subscriptions per hour reached/);
      assert.equal(output.includes(CODE), false);
      assert.equal(output.includes(instance.keys.privateKey), false);
    });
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
