"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { APP_JS, TEXTS, renderIndexHtml } = require("../lib/client-assets");
const { createBrowserSubscription, createStorage, keyBuffer, openPage } = require("./helpers/fake-browser");
const { createVapidKeys } = require("./helpers/fixtures");

const CODE = "k7q2-m9xf-3rtp";
const texts = TEXTS.de;

function page(overrides = {}) {
  return { title: "Haus", language: "de", publicKey: createVapidKeys().publicKey, ...overrides };
}

const accept = () => [201, { ok: true }];
const refresh = () => [200, { ok: true }];
const blocked = () => [403, { error: "device is blocked", reason: "blocked" }];
const codeRequired = () => [403, { error: "registration code required", reason: "code-required" }];
// Where the page keeps the endpoint of a subscription it gave up.
const REPLACES_KEY = "web-push-replaces:/push/";
const NOTHING_OFFERED = { enable: false, disable: false, name: false, code: false };

/** A subscription that the browser made with another server key than the page now has. */
function subscriptionOfOldKey() {
  return createBrowserSubscription({ applicationServerKey: keyBuffer(createVapidKeys().publicKey) });
}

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

test("after a change of the server key the device renews its subscription on its own", async () => {
  const old = subscriptionOfOldKey();
  const settings = page({ codeRequired: true });
  const app = await openPage({ page: settings, subscription: old, permission: "granted", respond: refresh });

  // The push service refuses every message for the old subscription, so it is given up.
  assert.deepEqual(app.state.unsubscribed, [old.endpoint]);
  assert.equal(app.state.subscribeCalls, 1);
  assert.equal(app.state.permissionRequests, 0);
  assert.deepEqual(Buffer.from(app.state.subscription.options.applicationServerKey), Buffer.from(settings.publicKey, "base64url"));

  // The server finds the device by its old endpoint: it keeps its name and needs no code.
  assert.equal(app.state.requests.length, 1);
  const [{ path, body }] = app.state.requests;
  assert.equal(path, "subscribe");
  assert.deepEqual(Object.keys(body), ["subscription", "appUrl", "replaces"]);
  assert.equal(body.replaces, old.endpoint);
  assert.equal(body.subscription.endpoint, app.state.subscription.endpoint);
  assert.notEqual(body.subscription.endpoint, old.endpoint);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, name: false, code: false });
  assert.equal(app.storage.items.size, 0);

  // The next visit is a refresh like any other.
  const next = await openPage({ page: settings, subscription: app.state.subscription, permission: "granted", storage: app.storage, respond: refresh });
  assert.deepEqual(next.state.requests.map((request) => Object.keys(request.body)), [["subscription", "appUrl"]]);
  assert.equal(next.state.subscribeCalls, 0);
  assert.deepEqual(next.state.unsubscribed, []);
});

test("a subscription of the current key, or one that does not tell its key, is left alone", async () => {
  const settings = page();
  const candidates = [
    createBrowserSubscription({ applicationServerKey: keyBuffer(settings.publicKey) }),
    // A view on the bytes instead of the buffer itself.
    createBrowserSubscription({ applicationServerKey: new Uint8Array(keyBuffer(settings.publicKey)) }),
    createBrowserSubscription(),
    createBrowserSubscription({ applicationServerKey: null }),
    createBrowserSubscription({ applicationServerKey: new ArrayBuffer(0) }),
    createBrowserSubscription({ applicationServerKey: new Uint8Array(64).buffer }),
  ];
  for (const [index, subscription] of candidates.entries()) {
    const app = await openPage({ page: settings, subscription, permission: "granted", respond: refresh });
    assert.deepEqual(app.state.unsubscribed, [], String(index));
    assert.equal(app.state.subscribeCalls, 0, String(index));
    assert.deepEqual(app.state.requests.map((request) => Object.keys(request.body)), [["subscription", "appUrl"]], String(index));
    assert.equal(app.state.requests[0].body.subscription.endpoint, subscription.endpoint, String(index));
    assert.equal(app.view().status, texts.enabled, String(index));
  }

  // One differing byte is another key.
  const almost = new Uint8Array(keyBuffer(settings.publicKey));
  almost[64] ^= 1;
  const other = await openPage({ page: settings, subscription: createBrowserSubscription({ applicationServerKey: almost.buffer }), permission: "granted", respond: refresh });
  assert.equal(other.state.unsubscribed.length, 1);
});

test("when the browser wants a tap for the new subscription, the page asks for one, not for the code", async () => {
  const old = subscriptionOfOldKey();
  const settings = page({ codeRequired: true });
  const app = await openPage({ page: settings, subscription: old, permission: "granted", subscribeNeedsTap: true, respond: refresh });

  assert.equal(app.state.subscribeCalls, 1);
  assert.equal(app.state.requests.length, 0);
  // Only the button: the device keeps its name, so the page does not ask for one either.
  const renewView = { status: texts.disabled, hint: texts.renew, enable: true, disable: false, name: false, code: false };
  assert.deepEqual(app.view(), renewView);
  assert.equal(app.storage.items.get(REPLACES_KEY), old.endpoint);

  // The page is closed and opened again: the browser has no subscription any more, the page still knows.
  const later = await openPage({ page: settings, permission: "granted", subscribeNeedsTap: true, storage: app.storage, respond: refresh });
  assert.deepEqual(later.view(), renewView);
  assert.equal(later.state.requests.length, 0);

  await later.element("enable").click();
  assert.equal(later.state.requests.length, 1);
  const [{ body }] = later.state.requests;
  // No code, and an empty name: the server keeps the name of the entry it replaces.
  assert.deepEqual(Object.keys(body), ["subscription", "name", "appUrl", "replaces"]);
  assert.equal(body.name, "");
  assert.equal(body.replaces, old.endpoint);
  assert.deepEqual(later.view(), { status: texts.enabled, hint: "", enable: false, disable: true, name: false, code: false });
  assert.equal(later.storage.items.size, 0);
});

test("a renewal that the server cannot match needs the code like a new device", async () => {
  // On its own: the server removed the entry in the meantime.
  const answers = [codeRequired(), accept()];
  const app = await openPage({ page: page({ codeRequired: true }), subscription: subscriptionOfOldKey(), permission: "granted", respond: () => answers.shift() });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, name: true, code: true });
  assert.equal(app.storage.items.size, 0);
  app.element("code").value = CODE;
  await app.element("enable").click();
  assert.deepEqual(Object.keys(app.state.requests[1].body), ["subscription", "name", "appUrl", "code"]);
  assert.equal(app.view().status, texts.enabled);

  // With a tap: the same answer brings the code field back.
  const old = subscriptionOfOldKey();
  const tapped = await openPage({
    page: page({ codeRequired: true }),
    subscription: old,
    permission: "granted",
    subscribeNeedsTap: true,
    respond: codeRequired,
  });
  assert.equal(tapped.view().code, false);
  await tapped.element("enable").click();
  assert.equal(tapped.state.requests[0].body.replaces, old.endpoint);
  assert.deepEqual(tapped.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, name: true, code: true });
  assert.equal(tapped.storage.items.size, 0);
  // From here on the code is needed before anything is sent.
  await tapped.element("enable").click();
  assert.equal(tapped.view().hint, texts.codeMissing);
  assert.equal(tapped.state.requests.length, 1);
});

test("an answer that says nothing about the device keeps the renewal for the next visit", async () => {
  const old = subscriptionOfOldKey();
  const settings = page({ codeRequired: true });
  const offline = await openPage({
    page: settings,
    subscription: old,
    permission: "granted",
    respond: () => { throw new TypeError("Failed to fetch"); },
  });
  assert.equal(offline.view().hint, `${texts.failed} Failed to fetch`);
  assert.equal(offline.storage.items.get(REPLACES_KEY), old.endpoint);

  // The browser has the new subscription by now; the server still has to learn what it replaces.
  const next = await openPage({ page: settings, subscription: offline.state.subscription, permission: "granted", storage: offline.storage, respond: refresh });
  assert.equal(next.state.subscribeCalls, 0);
  assert.equal(next.state.requests[0].body.replaces, old.endpoint);
  assert.equal(next.view().status, texts.enabled);
  assert.equal(next.storage.items.size, 0);
});

test("a browser without storage renews for as long as the page stays open", async () => {
  const old = subscriptionOfOldKey();
  const app = await openPage({ page: page({ codeRequired: true }), subscription: old, permission: "granted", storage: null, respond: refresh });
  assert.equal(app.state.requests[0].body.replaces, old.endpoint);
  assert.equal(app.view().status, texts.enabled);

  const tapped = await openPage({
    page: page({ codeRequired: true }),
    subscription: old,
    permission: "granted",
    storage: null,
    subscribeNeedsTap: true,
    respond: refresh,
  });
  assert.deepEqual(tapped.view(), { status: texts.disabled, hint: texts.renew, enable: true, disable: false, name: false, code: false });
  await tapped.element("enable").click();
  assert.equal(tapped.state.requests[0].body.replaces, old.endpoint);
  assert.equal("code" in tapped.state.requests[0].body, false);
  assert.equal(tapped.view().status, texts.enabled);

  // Storage that refuses to be written, as with all cookies blocked.
  const refusing = createStorage();
  refusing.setItem = () => { throw new Error("The operation is insecure."); };
  const locked = await openPage({ page: page(), subscription: old, permission: "granted", storage: refusing, respond: refresh });
  assert.equal(locked.state.requests[0].body.replaces, old.endpoint);
  assert.equal(locked.view().status, texts.enabled);
});

test("a blocked device is told so and offered nothing", async () => {
  // On a visit of the page.
  const visit = await openPage({ page: page({ codeRequired: true }), subscription: createBrowserSubscription(), permission: "granted", respond: blocked });
  assert.deepEqual(visit.view(), { status: texts.blocked, hint: "", ...NOTHING_OFFERED });

  // A new subscription takes the block along, and the server has it by then.
  const old = subscriptionOfOldKey();
  const renewed = await openPage({ page: page(), subscription: old, permission: "granted", respond: blocked });
  assert.equal(renewed.state.requests[0].body.replaces, old.endpoint);
  assert.deepEqual(renewed.view(), { status: texts.blocked, hint: "", ...NOTHING_OFFERED });
  assert.equal(renewed.storage.items.size, 0);

  // After a tap.
  const tapped = await openPage({ page: page(), subscription: old, permission: "granted", subscribeNeedsTap: true, respond: blocked });
  await tapped.element("enable").click();
  assert.deepEqual(tapped.view(), { status: texts.blocked, hint: "", ...NOTHING_OFFERED });
  assert.equal(tapped.storage.items.size, 0);
  assert.notEqual(texts.blocked, TEXTS.en.blocked);
});

test("disabling also forgets a renewal that was still open", async () => {
  const givenUp = "https://fcm.googleapis.com/fcm/send/given-up";
  const storage = createStorage();
  storage.setItem(REPLACES_KEY, givenUp);
  const answers = [[500, { error: "subscription could not be stored" }], refresh()];
  const app = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", storage, respond: () => answers.shift() });
  assert.equal(app.state.requests[0].body.replaces, givenUp);
  assert.equal(storage.items.get(REPLACES_KEY), givenUp);

  // Otherwise the next "enable" would name an entry that this device left on purpose.
  await app.element("disable").click();
  assert.equal(app.state.requests.at(-1).path, "unsubscribe");
  assert.equal(storage.items.size, 0);
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, name: true, code: false });
});
