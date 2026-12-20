"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { APP_JS, TEXTS, renderIndexHtml } = require("../lib/client-assets");
const { createBrowserSubscription, openPage } = require("./helpers/fake-browser");
const { createVapidKeys } = require("./helpers/fixtures");

const CODE = "k7q2-m9xf-3rtp";
const texts = TEXTS.de;

function page(overrides = {}) {
  return { title: "Haus", language: "de", publicKey: createVapidKeys().publicKey, ...overrides };
}

const accept = () => [201, { ok: true }];

test("the page script and the embedded configuration are well-formed", () => {
  assert.doesNotThrow(() => new Function(APP_JS));
  const html = renderIndexHtml(page({ title: "</script><script>alert(1)</script>", codeRequired: true }));
  assert.equal(html.includes("<script>alert(1)"), false);
  const config = JSON.parse(html.match(/<script id="web-push-config" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(config.codeRequired, true);
  assert.deepEqual(Object.keys(config.texts.reasons), ["code-required", "code-invalid", "code-locked", "rate-limited"]);
  assert.deepEqual(Object.keys(TEXTS.en), Object.keys(TEXTS.de));
  assert.deepEqual(Object.keys(TEXTS.en.reasons), Object.keys(TEXTS.de.reasons));
});

test("without a registration code one tap subscribes the device", async () => {
  const app = await openPage({ page: page(), respond: accept });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, name: true, code: false });
  assert.equal(app.state.requests.length, 0);

  app.element("name").value = "Tablet";
  await app.element("enable").click();
  assert.equal(app.state.requests.length, 1);
  const [{ path, body, headers }] = app.state.requests;
  assert.equal(path, "subscribe");
  assert.deepEqual(headers, { "Content-Type": "application/json" });
  assert.deepEqual(Object.keys(body), ["subscription", "name", "appUrl"]);
  assert.equal(body.name, "Tablet");
  assert.equal(body.subscription.endpoint, app.state.subscription.endpoint);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, name: false, code: false });
});

test("with a registration code the page asks for it before anything else", async () => {
  const answers = [[403, { error: "registration code is not correct", reason: "code-invalid" }], accept()];
  const app = await openPage({ page: page({ codeRequired: true }), respond: () => answers.shift() });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, name: true, code: true });

  // No code: nothing is sent and the browser is not asked for permission.
  await app.element("enable").click();
  assert.equal(app.view().hint, texts.codeMissing);
  assert.equal(app.element("code").focused, true);
  assert.equal(app.state.requests.length, 0);
  assert.equal(app.state.permissionRequests, 0);

  // Wrong code: the form stays, so the person can correct it.
  app.element("code").value = "wrong-code";
  await app.element("enable").click();
  assert.equal(app.state.requests[0].body.code, "wrong-code");
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-invalid"], enable: true, disable: false, name: true, code: true });
  assert.equal(app.element("code").value, "wrong-code");

  // Right code: the browser keeps its subscription, only the server call is repeated.
  app.element("code").value = `  ${CODE} `;
  await app.element("enable").click();
  assert.equal(app.state.requests[1].body.code, CODE);
  assert.equal(app.state.requests[1].body.subscription.endpoint, app.state.requests[0].body.subscription.endpoint);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, name: false, code: false });
  assert.equal(app.element("code").value, "");
});

test("a known device refreshes its entry without code or questions", async () => {
  const subscription = createBrowserSubscription();
  const app = await openPage({ page: page({ codeRequired: true }), subscription, permission: "granted", respond: () => [200, { ok: true }] });
  assert.deepEqual(app.state.requests.map(({ path, body }) => [path, Object.keys(body)]), [["subscribe", ["subscription", "appUrl"]]]);
  assert.equal(app.state.requests[0].body.subscription.endpoint, subscription.endpoint);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, name: false, code: false });
});

test("a device the server no longer knows is asked for the code", async () => {
  const answers = [[403, { error: "registration code required", reason: "code-required" }], accept()];
  // The page was loaded before the code was set, so it does not know about it yet.
  const app = await openPage({
    page: page({ codeRequired: false }),
    subscription: createBrowserSubscription(),
    permission: "granted",
    respond: () => answers.shift(),
  });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, name: true, code: true });

  app.element("code").value = CODE;
  await app.element("enable").click();
  assert.equal(app.state.requests[1].body.code, CODE);
  assert.equal(app.view().status, texts.enabled);
});

test("the server's answer to an unexpected code request shows the field", async () => {
  const answers = [[403, { error: "registration code required", reason: "code-required" }]];
  const app = await openPage({ page: page({ codeRequired: false }), respond: () => answers.shift() });
  await app.element("enable").click();
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, name: true, code: true });
});

test("other refusals are shown and leave the device unsubscribed", async () => {
  const limit = await openPage({
    page: page(),
    subscription: createBrowserSubscription(),
    permission: "granted",
    respond: () => [507, { error: "subscription limit reached" }],
  });
  assert.deepEqual(limit.view(), { status: texts.disabled, hint: `${texts.failed} subscription limit reached`, enable: true, disable: false, name: true, code: false });

  for (const reason of ["code-locked", "rate-limited"]) {
    const app = await openPage({ page: page({ codeRequired: true }), respond: () => [429, { error: "try again later", reason }] });
    app.element("code").value = CODE;
    await app.element("enable").click();
    assert.equal(app.view().hint, texts.reasons[reason], reason);
    assert.equal(app.view().enable, true);
  }

  // A reason the page has no text for falls back to the server's message.
  const unknown = await openPage({ page: page(), respond: () => [400, { error: "something else", reason: "constructor" }] });
  await unknown.element("enable").click();
  assert.equal(unknown.view().hint, `${texts.failed} something else`);
});

test("a failed refresh does not claim that the device is unsubscribed", async () => {
  const offline = await openPage({
    page: page(),
    subscription: createBrowserSubscription(),
    permission: "granted",
    respond: () => { throw new TypeError("Failed to fetch"); },
  });
  assert.deepEqual(offline.view(), { status: "", hint: `${texts.failed} Failed to fetch`, enable: false, disable: false, name: false, code: false });

  const broken = await openPage({
    page: page(),
    subscription: createBrowserSubscription(),
    permission: "granted",
    respond: () => [500, { error: "subscription could not be stored" }],
  });
  assert.equal(broken.view().status, "");
  assert.equal(broken.view().enable, false);
});

test("disabling removes the subscription on the server and in the browser", async () => {
  const subscription = createBrowserSubscription();
  const app = await openPage({ page: page({ codeRequired: true }), subscription, permission: "granted", respond: () => [200, { ok: true }] });
  await app.element("disable").click();
  assert.deepEqual(app.state.requests.at(-1), { path: "unsubscribe", body: { endpoint: subscription.endpoint }, headers: { "Content-Type": "application/json" } });
  assert.equal(app.state.subscription, null);
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, name: true, code: true });
});

test("blocked notifications are reported instead of asked for again", async () => {
  const blocked = await openPage({ page: page(), permission: "denied", respond: accept });
  assert.equal(blocked.view().status, texts.denied);
  assert.equal(blocked.view().enable, false);

  const refused = await openPage({ page: page(), grant: "denied", respond: accept });
  await refused.element("enable").click();
  assert.equal(refused.view().status, texts.denied);
  assert.equal(refused.state.requests.length, 0);
});
