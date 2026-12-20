"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { createSubscription } = require("../helpers/fixtures");
const { findNodeRed, startNodeRed } = require("../helpers/node-red-instance");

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

const GET_ROUTES = ["/push/", "/push/app.js", "/push/sw.js", "/push/manifest.webmanifest", "/push/icon.svg"];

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
      assert.equal(instance.stored().length, 0);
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
      // The refresh on the next visit carries no code.
      assert.equal((await post(instance, "subscribe", { subscription: first }, fromPage)).status, 200);
      assert.deepEqual(instance.stored().map((entry) => entry.endpoint), [first.endpoint]);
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

    await t.test("keeps the registration code and the private key out of the log", () => {
      const output = instance.output();
      assert.match(output, /limit of 3 new subscriptions per hour reached/);
      assert.equal(output.includes(CODE), false);
      assert.equal(output.includes(instance.keys.privateKey), false);
    });
  });
}
