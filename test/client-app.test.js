"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { APP_JS, DEFAULT_LANGUAGE, TEXTS, isLanguage, pickLanguage, renderIndexHtml } = require("../lib/client-assets");
const { createBrowserSubscription, createStorage, keyBuffer, openPage } = require("./helpers/fake-browser");
const { createVapidKeys } = require("./helpers/fixtures");

const CODE = "k7q2-m9xf-3rtp";
const texts = TEXTS.de;

function page(overrides = {}) {
  return { title: "Haus", language: "de", publicKey: createVapidKeys().publicKey, ...overrides };
}

const NAME = "Tablet";
const accept = () => [201, { ok: true, name: NAME }];
const refresh = () => [200, { ok: true, name: NAME }];
const blocked = () => [403, { error: "device is blocked", reason: "blocked" }];
const codeRequired = () => [403, { error: "registration code required", reason: "code-required" }];
// Where the page keeps the endpoint of a subscription it gave up: one that a
// new one takes the place of, and one the server has not been told of.
const REPLACES_KEY = "web-push-replaces:/push/";
const LEFT_KEY = "web-push-left:/push/";
const NOTHING_OFFERED = { enable: false, disable: false, test: false, name: false, saveName: false, code: false };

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
  assert.deepEqual(Object.keys(config.texts.reasons), [
    "code-required",
    "code-invalid",
    "code-locked",
    "rate-limited",
    "not-registered",
    "expired",
    "too-many-requests",
    "unknown-push-service",
  ]);
  assert.deepEqual(Object.keys(TEXTS.en), Object.keys(TEXTS.de));
  assert.deepEqual(Object.keys(TEXTS.en.reasons), Object.keys(TEXTS.de.reasons));
  // No text of one language was left in the other, and none is empty.
  for (const key of Object.keys(TEXTS.en)) {
    if (key !== "reasons") {
      assert.notEqual(TEXTS.en[key], TEXTS.de[key], key);
      assert.ok(TEXTS.en[key].length > 0 && TEXTS.de[key].length > 0, key);
    }
  }
  for (const key of Object.keys(TEXTS.en.reasons)) {
    assert.notEqual(TEXTS.en.reasons[key], TEXTS.de.reasons[key], key);
  }
});

test("the page says what it is for, in its language and with its title", () => {
  const german = renderIndexHtml(page({ title: "Haus & <Hof>" }));
  assert.match(german, /<html lang="de">/);
  assert.ok(german.includes('<p id="intro">Hier lässt sich einstellen, ob dieses Gerät Benachrichtigungen von „Haus &amp; &lt;Hof&gt;“ erhält.</p>'));
  const english = renderIndexHtml(page({ title: "Home", language: "en" }));
  assert.match(english, /<html lang="en">/);
  assert.ok(english.includes('<p id="intro">Here you choose whether this device receives notifications from “Home”.</p>'));
  // A title is text, also where it looks like a pattern of String.replace().
  assert.ok(renderIndexHtml(page({ title: "A $& B $1" })).includes("von „A $&amp; B $1“ erhält"));
  // Every button carries its text, and an unknown language means English.
  for (const [id, key] of [["enable", "enable"], ["disable", "disable"], ["test", "test"], ["save-name", "saveName"]]) {
    assert.ok(german.includes(`>${texts[key]}</button>`), id);
    assert.match(german, new RegExp(`<button id="${id}" type="button"[^>]* hidden>`), id);
  }
  for (const language of ["fr", "constructor", "__proto__", undefined]) {
    assert.match(renderIndexHtml(page({ language })), /<html lang="en">/, String(language));
  }
});

test("the language of a browser is read from its Accept-Language header", () => {
  assert.equal(DEFAULT_LANGUAGE, "en");
  const cases = [
    // What browsers send.
    ["de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7", "de"],
    ["en-US,en;q=0.9,de;q=0.8", "en"],
    ["de", "de"],
    ["DE-at", "de"],
    ["fr-FR,fr;q=0.9,de;q=0.5,en;q=0.4", "de"],
    ["fr-FR,fr;q=0.9", "en"],
    // The weights decide, not the order.
    ["en;q=0.3,de;q=0.9", "de"],
    ["de;q=0.3,en;q=0.9", "en"],
    // Equal weights: the first one.
    ["de,en", "de"],
    ["en,de", "en"],
    // A weight of 0 means "not this language".
    ["de;q=0,fr", "en"],
    ["de;q=0", "en"],
    // "*" stands for any language, and the page then uses its default.
    ["fr,*;q=0.8,de;q=0.5", "en"],
    ["*", "en"],
    // White space, other parameters, and what is no header at all.
    [" de ; q=0.8 , en ; q=0.2 ", "de"],
    ["de;level=1;q=0.1,en;q=0.2", "en"],
    // A weight that is none takes its language out, like a weight of 0.
    ["de;q=abc,en;q=0.1", "en"],
    ["de;q=1.5,en;q=0.1", "en"],
    ["de;q=0.5.5,en;q=0.1", "en"],
    ["de;q=,en;q=0.1", "en"],
    ["de;q=-1,en;q=0.1", "en"],
    // Only digits and a point make a weight, however else a number is written.
    ["de;q=1e0,en;q=0.1", "en"],
    ["de;q=+1,en;q=0.1", "en"],
    ["de;q=0x1,en;q=0.1", "en"],
    // The name of the weight in capitals.
    ["de;Q=0,en;q=0.1", "en"],
    ["en;Q=0.2,de;Q=0.7", "de"],
    ["", "en"],
    [",,;;", "en"],
    ["constructor,__proto__,toString", "en"],
    [undefined, "en"],
    [null, "en"],
    [["de"], "en"],
    [{ toString: () => "de" }, "en"],
  ];
  for (const [header, language] of cases) {
    assert.equal(pickLanguage(header), language, JSON.stringify(header));
  }
  // What follows the first 1000 characters is not read.
  assert.equal(pickLanguage(`${"fr,".repeat(333)}xde`), "en");
  assert.equal(pickLanguage(`${"fr,".repeat(332)}de`), "de");
  assert.equal(pickLanguage(`${"x".repeat(200_000)},de`), "en");

  // Only the languages that the page has texts for count as languages.
  assert.deepEqual(Object.keys(TEXTS).filter(isLanguage), ["de", "en"]);
  for (const name of ["fr", "", "constructor", "__proto__", "toString", undefined, null, 5]) {
    assert.equal(isLanguage(name), false, String(name));
  }
});

test("the page follows the colour scheme of the device", () => {
  const html = renderIndexHtml(page());
  // The browser draws its own parts to match, also before the style is read.
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const light = style.match(/:root \{ color-scheme: light dark; ([^}]*)\}/)[1];
  const dark = style.match(/@media \(prefers-color-scheme: dark\) \{\s*:root \{ ([^}]*)\}/)[1];
  const colours = (rule) => Object.fromEntries([...rule.matchAll(/(--[a-z-]+): (#[0-9a-f]{3,6});/g)].map(([, name, value]) => [name, value]));
  const schemes = { light: colours(light), dark: colours(dark) };
  assert.deepEqual(Object.keys(schemes.dark), Object.keys(schemes.light));
  assert.equal(Object.keys(schemes.light).length, 12);
  // Every colour the rules below use is one of these, each of them is used,
  // and no rule names a colour of its own, which would stay in both schemes.
  const rules = style.replace(/:root \{[^}]*\}/g, "");
  const used = new Set([...rules.matchAll(/var\((--[a-z-]+)\)/g)].map(([, name]) => name));
  assert.deepEqual([...used].sort(), Object.keys(schemes.light).sort());
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(white|black)\b(?!-)/i);
  assert.match(rules, /\n {2}body \{[^}]*background: var\(--page\); color: var\(--text\);/);

  // Relative luminance and contrast as WCAG 2 defines them.
  const luminance = (hex) => {
    const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(full.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  for (const [scheme, c] of Object.entries(schemes)) {
    // Text needs 4.5 to 1, the outline of a field or button 3 to 1.
    assert.ok(contrast(c["--text"], c["--page"]) >= 7, `${scheme}: text`);
    assert.ok(contrast(c["--muted"], c["--page"]) >= 4.5, `${scheme}: hints`);
    assert.ok(contrast(c["--on-accent"], c["--accent"]) >= 4.5, `${scheme}: button text`);
    assert.ok(contrast(c["--quiet"], c["--page"]) >= 4.5, `${scheme}: text of the second button`);
    assert.ok(contrast(c["--text"], c["--field"]) >= 7, `${scheme}: text in a field`);
    assert.ok(contrast(c["--muted"], c["--field"]) >= 4.5, `${scheme}: example in a field`);
    assert.ok(contrast(c["--text"], c["--card"]) >= 7, `${scheme}: text of a message`);
    assert.ok(contrast(c["--muted"], c["--card"]) >= 4.5, `${scheme}: time of a message`);
    assert.ok(contrast(c["--quiet"], c["--card"]) >= 4.5, `${scheme}: mark of a new message, way back to the list`);
    assert.ok(contrast(c["--on"], c["--page"]) >= 3, `${scheme}: dot before the status`);
    assert.ok(contrast(c["--accent"], c["--page"]) >= 3, `${scheme}: button against the page`);
    assert.ok(contrast(c["--field-border"], c["--page"]) >= 3, `${scheme}: outline of a field`);
  }
});

test("without a registration code one tap subscribes the device", async () => {
  const app = await openPage({ page: page(), respond: accept });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: false });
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
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });
});

test("with a registration code the page asks for it before anything else", async () => {
  const answers = [[403, { error: "registration code is not correct", reason: "code-invalid" }], accept()];
  const app = await openPage({ page: page({ codeRequired: true }), respond: () => answers.shift() });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: true });

  // No code: nothing is sent and the browser is not asked for permission.
  app.element("name").value = NAME;
  await app.element("enable").click();
  assert.equal(app.view().hint, texts.codeMissing);
  assert.equal(app.element("code").focused, true);
  assert.equal(app.state.requests.length, 0);
  assert.equal(app.state.permissionRequests, 0);

  // Wrong code: the form stays, so the person can correct it.
  app.element("code").value = "wrong-code";
  await app.element("enable").click();
  assert.equal(app.state.requests[0].body.code, "wrong-code");
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-invalid"], enable: true, disable: false, test: false, name: true, saveName: false, code: true });
  assert.equal(app.element("code").value, "wrong-code");

  // Right code: the browser keeps its subscription, only the server call is repeated.
  app.element("code").value = `  ${CODE} `;
  await app.element("enable").click();
  assert.equal(app.state.requests[1].body.code, CODE);
  assert.equal(app.state.requests[1].body.subscription.endpoint, app.state.requests[0].body.subscription.endpoint);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });
  assert.equal(app.element("code").value, "");
});

test("a known device refreshes its entry without code or questions", async () => {
  const subscription = createBrowserSubscription();
  const app = await openPage({ page: page({ codeRequired: true }), subscription, permission: "granted", respond: refresh });
  assert.deepEqual(app.state.requests.map(({ path, body }) => [path, Object.keys(body)]), [["subscribe", ["subscription", "appUrl"]]]);
  assert.equal(app.state.requests[0].body.subscription.endpoint, subscription.endpoint);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });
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
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, test: false, name: true, saveName: false, code: true });

  app.element("name").value = NAME;
  app.element("code").value = CODE;
  await app.element("enable").click();
  assert.equal(app.state.requests[1].body.code, CODE);
  assert.equal(app.view().status, texts.enabled);
});

test("the server's answer to an unexpected code request shows the field", async () => {
  const answers = [[403, { error: "registration code required", reason: "code-required" }]];
  const app = await openPage({ page: page({ codeRequired: false }), respond: () => answers.shift() });
  app.element("name").value = NAME;
  await app.element("enable").click();
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, test: false, name: true, saveName: false, code: true });
});

test("other refusals are shown and leave the device unsubscribed", async () => {
  const limit = await openPage({
    page: page(),
    subscription: createBrowserSubscription(),
    permission: "granted",
    respond: () => [507, { error: "subscription limit reached" }],
  });
  assert.deepEqual(limit.view(), { status: texts.disabled, hint: `${texts.failed} subscription limit reached`, enable: true, disable: false, test: false, name: true, saveName: false, code: false });

  for (const reason of ["code-locked", "rate-limited"]) {
    const app = await openPage({ page: page({ codeRequired: true }), respond: () => [429, { error: "try again later", reason }] });
    app.element("name").value = NAME;
    app.element("code").value = CODE;
    await app.element("enable").click();
    assert.equal(app.view().hint, texts.reasons[reason], reason);
    assert.equal(app.view().enable, true);
  }

  // A reason the page has no text for falls back to the server's message.
  const unknown = await openPage({ page: page(), respond: () => [400, { error: "something else", reason: "constructor" }] });
  unknown.element("name").value = NAME;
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
  assert.deepEqual(offline.view(), { status: "", hint: `${texts.failed} Failed to fetch`, enable: false, disable: false, test: false, name: false, saveName: false, code: false });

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
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: true });
});

test("a device leaves without the server, which hears of it on the next visit", async () => {
  // No answer, a server that fails, and a login page in the place of the server.
  for (const away of [
    () => { throw new TypeError("Failed to fetch"); },
    () => [500, { error: "unsubscribe failed" }],
    () => [401, null],
    () => [200, null],
  ]) {
    const storage = createStorage();
    const subscription = createBrowserSubscription();
    const app = await openPage({
      page: page({ codeRequired: true }),
      subscription,
      permission: "granted",
      storage,
      respond: (path) => (path === "unsubscribe" ? away() : refresh()),
    });
    await app.element("disable").click();
    // From now on nothing arrives on this device, whatever the server knows.
    assert.deepEqual(app.state.unsubscribed, [subscription.endpoint]);
    assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.notTold, enable: true, disable: false, test: false, name: true, saveName: false, code: true });
    assert.deepEqual([...storage.items], [[LEFT_KEY, subscription.endpoint]]);
    assert.equal(app.element("disable").disabled, false);

    // The server is still away: the page says what holds for the device, and keeps the rest to itself.
    const early = await openPage({ page: page(), permission: "granted", storage, respond: away });
    assert.deepEqual(early.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: false });
    assert.equal(storage.items.get(LEFT_KEY), subscription.endpoint);

    const next = await openPage({ page: page(), permission: "granted", storage, respond: refresh });
    assert.deepEqual(next.state.requests.map(({ path, body }) => ({ path, body })), [{ path: "unsubscribe", body: { endpoint: subscription.endpoint } }]);
    assert.equal(storage.items.size, 0);
    assert.equal(next.view().status, texts.disabled);
  }
});

test("the server is told of a permission that was taken away in the meantime as well", async () => {
  const storage = createStorage();
  storage.setItem(LEFT_KEY, "https://fcm.googleapis.com/fcm/send/left");
  const app = await openPage({ page: page(), permission: "denied", storage, respond: refresh });
  assert.equal(app.state.requests[0].body.endpoint, "https://fcm.googleapis.com/fcm/send/left");
  assert.equal(storage.items.size, 0);
  assert.equal(app.view().status, texts.denied);
});

test("a device that left gives its place back before it subscribes anew", async () => {
  // Without storage as well, for as long as the page stays open.
  for (const storage of [createStorage(), null]) {
    const subscription = createBrowserSubscription();
    let away = false;
    const app = await openPage({
      page: page(),
      subscription,
      permission: "granted",
      storage,
      respond: () => {
        if (away) { throw new TypeError("Failed to fetch"); }
        return refresh();
      },
    });
    away = true;
    await app.element("disable").click();
    assert.equal(app.view().hint, texts.notTold);

    away = false;
    app.state.requests.length = 0;
    await app.element("enable").click();
    // The other way round, a store with one place would turn the device away.
    assert.deepEqual(app.state.requests.map(({ path }) => path), ["unsubscribe", "subscribe"]);
    assert.deepEqual(app.state.requests[0].body, { endpoint: subscription.endpoint });
    assert.notEqual(app.state.requests[1].body.subscription.endpoint, subscription.endpoint);
    assert.equal(app.view().status, texts.enabled);
    assert.equal(app.view().hint, "");

    // Told once, and never again.
    await app.element("disable").click();
    assert.deepEqual(app.state.requests.map(({ path }) => path), ["unsubscribe", "subscribe", "unsubscribe"]);
    assert.notEqual(app.state.requests[2].body.endpoint, subscription.endpoint);
  }
});

test("a subscription in use is never taken from the server", async () => {
  const subscription = createBrowserSubscription();
  const storage = createStorage();
  storage.setItem(LEFT_KEY, subscription.endpoint);
  const app = await openPage({ page: page(), subscription, permission: "granted", storage, respond: refresh });
  assert.deepEqual(app.state.requests.map(({ path }) => path), ["subscribe"]);
  assert.equal(storage.items.size, 0);
  assert.equal(app.view().status, texts.enabled);
});

test("a browser that does not let go of its subscription stays subscribed", async () => {
  const subscription = createBrowserSubscription();
  const app = await openPage({ page: page(), subscription, permission: "granted", respond: refresh });
  subscription.unsubscribe = async () => { throw new Error("AbortError"); };
  await app.element("disable").click();
  assert.deepEqual(app.state.requests.map(({ path }) => path), ["subscribe"]);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: `${texts.failed} AbortError`, enable: false, disable: true, test: true, name: true, saveName: false, code: false });
  assert.equal(app.storage.items.size, 0);
  assert.equal(app.element("disable").disabled, false);
});

test("a browser with an unknown push service learns why it is refused", async () => {
  const app = await openPage({
    page: page(),
    respond: () => [400, { error: "subscription endpoint is not a known push service", reason: "unknown-push-service" }],
  });
  app.element("name").value = NAME;
  await app.element("enable").click();
  assert.equal(app.view().hint, texts.reasons["unknown-push-service"]);
  assert.equal(app.view().enable, true);
});

test("blocked notifications are reported instead of asked for again", async () => {
  const blocked = await openPage({ page: page(), permission: "denied", respond: accept });
  assert.equal(blocked.view().status, texts.denied);
  assert.equal(blocked.view().enable, false);

  const refused = await openPage({ page: page(), grant: "denied", respond: accept });
  refused.element("name").value = NAME;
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
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });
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
  const renewView = { status: texts.disabled, hint: texts.renew, enable: true, disable: false, test: false, name: false, saveName: false, code: false };
  assert.deepEqual(app.view(), renewView);
  assert.equal(app.storage.items.get(REPLACES_KEY), old.endpoint);

  // The page is closed and opened again: the browser has no subscription any more, the page still knows.
  const later = await openPage({ page: settings, permission: "granted", subscribeNeedsTap: true, storage: app.storage, respond: refresh });
  assert.deepEqual(later.view(), renewView);
  assert.equal(later.state.requests.length, 0);

  await later.element("enable").click();
  assert.equal(later.state.requests.length, 1);
  const [{ body }] = later.state.requests;
  // No code and no name: the server keeps the name of the entry it replaces.
  assert.deepEqual(Object.keys(body), ["subscription", "appUrl", "replaces"]);
  assert.equal(body.replaces, old.endpoint);
  assert.deepEqual(later.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });
  assert.equal(later.storage.items.size, 0);
});

test("a renewal that the server cannot match needs the code like a new device", async () => {
  // On its own: the server removed the entry in the meantime.
  const answers = [codeRequired(), accept()];
  const app = await openPage({ page: page({ codeRequired: true }), subscription: subscriptionOfOldKey(), permission: "granted", respond: () => answers.shift() });
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, test: false, name: true, saveName: false, code: true });
  assert.equal(app.storage.items.size, 0);
  app.element("name").value = NAME;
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
  assert.deepEqual(tapped.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, test: false, name: true, saveName: false, code: true });
  assert.equal(tapped.storage.items.size, 0);
  // From here on a name and the code are needed before anything is sent.
  await tapped.element("enable").click();
  assert.equal(tapped.view().hint, texts.nameMissing);
  tapped.element("name").value = NAME;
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
  assert.deepEqual(tapped.view(), { status: texts.disabled, hint: texts.renew, enable: true, disable: false, test: false, name: false, saveName: false, code: false });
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
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: false });
});

test("a subscribed device sees the name the server has for it and can change it", async () => {
  const subscription = createBrowserSubscription();
  const answers = [[200, { ok: true, name: "Tablet" }]];
  const app = await openPage({ page: page(), subscription, permission: "granted", respond: () => answers.shift() });
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });
  assert.equal(app.element("name").value, "Tablet");

  // Saving is offered while the field says something else than the server has.
  await app.element("name").type("Küche");
  assert.equal(app.view().saveName, true);
  await app.element("name").type("  Tablet ");
  assert.equal(app.view().saveName, false);
  await app.element("name").type(" Küche ");

  answers.push([200, { ok: true, name: "Küche" }]);
  await app.element("save-name").click();
  assert.deepEqual(app.state.requests.at(-1), {
    path: "rename",
    body: { endpoint: subscription.endpoint, name: " Küche " },
    headers: { "Content-Type": "application/json" },
  });
  // The field shows the name as the server keeps it.
  assert.equal(app.element("name").value, "Küche");
  assert.deepEqual(app.view(), { status: texts.enabled, hint: texts.nameSaved, enable: false, disable: true, test: true, name: true, saveName: false, code: false });
  assert.equal(app.element("save-name").disabled, false);

  // The return key of the keyboard saves as well, but only a changed name.
  await app.element("name").press("Enter");
  assert.equal(app.state.requests.length, 2);
  await app.element("name").type("Flur");
  await app.element("name").press("a");
  assert.equal(app.state.requests.length, 2);
  answers.push([200, { ok: true, name: "Flur" }]);
  await app.element("name").press("Enter");
  assert.equal(app.state.requests.length, 3);
  assert.equal(app.state.requests[2].body.name, "Flur");
  assert.equal(app.view().hint, texts.nameSaved);

  // An empty field is not saved: the page asks for a name, and the server keeps the old one.
  for (const save of [() => app.element("save-name").click(), () => app.element("name").press("Enter")]) {
    app.element("name").focused = false;
    await app.element("name").type("   ");
    assert.equal(app.view().saveName, true);
    await save();
    assert.equal(app.view().hint, texts.nameMissing);
    assert.equal(app.element("name").focused, true);
    assert.equal(app.state.requests.length, 3);
    assert.equal(app.element("save-name").disabled, false);
  }
});

test("a new device needs a name before anything else", async () => {
  const app = await openPage({ page: page({ codeRequired: true }), respond: accept });
  for (const empty of ["", "   "]) {
    app.element("name").focused = false;
    app.element("name").value = empty;
    app.element("code").value = CODE;
    await app.element("enable").click();
    assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.nameMissing, enable: true, disable: false, test: false, name: true, saveName: false, code: true });
    assert.equal(app.element("name").focused, true);
    assert.equal(app.state.requests.length, 0);
    assert.equal(app.state.permissionRequests, 0);
  }

  app.element("name").value = NAME;
  await app.element("enable").click();
  assert.equal(app.state.requests[0].body.name, NAME);
  assert.equal(app.view().status, texts.enabled);
  assert.equal(app.view().hint, "");
});

/** The part of `navigator` with which browsers based on Chromium tell about the device. */
function chromiumOn(model) {
  return {
    userAgentData: {
      getHighEntropyValues: async (hints) => ({ mobile: true, platform: "Android", ...([...hints].includes("model") && { model }) }),
    },
  };
}

test("the model of an Android device is offered as its name", async () => {
  const app = await openPage({ page: page(), navigator: chromiumOn("Pixel 7"), respond: (path, body) => [201, { ok: true, name: body.name }] });
  assert.equal(app.element("name").value, "Pixel 7");
  assert.equal(app.element("name").placeholder, texts.nameExample);
  await app.element("enable").click();
  assert.equal(app.state.requests[0].body.name, "Pixel 7");
  assert.equal(app.view().status, texts.enabled);

  // It is only offered: another name goes first, also after a refusal.
  const answers = [codeRequired(), [201, { ok: true, name: "Küche" }]];
  const own = await openPage({ page: page(), navigator: chromiumOn("SM-S911B"), respond: () => answers.shift() });
  own.element("name").value = "Küche";
  await own.element("enable").click();
  assert.equal(own.element("name").value, "Küche");
  own.element("code").value = CODE;
  await own.element("enable").click();
  assert.deepEqual(own.state.requests.map(({ body }) => body.name), ["Küche", "Küche"]);

  // A device that has a name keeps it, on a visit and with a new subscription.
  for (const subscription of [createBrowserSubscription(), subscriptionOfOldKey()]) {
    const known = await openPage({ page: page(), subscription, permission: "granted", navigator: chromiumOn("Pixel 7"), respond: refresh });
    assert.equal(known.element("name").value, NAME);
    assert.equal("name" in known.state.requests[0].body, false);
    assert.equal(known.view().saveName, false);
  }
  const renewed = await openPage({
    page: page(),
    subscription: subscriptionOfOldKey(),
    permission: "granted",
    subscribeNeedsTap: true,
    navigator: chromiumOn("Pixel 7"),
    respond: refresh,
  });
  assert.equal(renewed.view().name, false);
  await renewed.element("enable").click();
  assert.equal("name" in renewed.state.requests[0].body, false);
  assert.equal(renewed.element("name").value, NAME);
});

test("where the browser tells no model, the field is empty and shows an example", async () => {
  const silent = [
    {},
    chromiumOn(""),
    chromiumOn(undefined),
    { userAgentData: {} },
    { userAgentData: { getHighEntropyValues: async () => { throw new Error("NotAllowedError"); } } },
  ];
  for (const [index, navigator] of silent.entries()) {
    const app = await openPage({ page: page(), navigator, respond: accept });
    assert.equal(app.element("name").value, "", String(index));
    assert.equal(app.element("name").placeholder, texts.nameExample, String(index));
    assert.equal(app.view().enable, true, String(index));
  }

  const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)", platform: "iPhone", standalone: true };
  const ipad = { userAgent: "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X)", platform: "iPad", standalone: true };
  // How an iPad presents itself unless it is told otherwise.
  const ipadAsMac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5, standalone: true };
  const mac = { ...ipadAsMac, maxTouchPoints: 0, standalone: undefined };
  for (const [navigator, language, example] of [
    [iphone, "de", "z. B. iPhone Anna"],
    [iphone, "en", "e.g. Anna’s iPhone"],
    [ipad, "de", "z. B. iPad Anna"],
    [ipadAsMac, "en", "e.g. Anna’s iPad"],
    [mac, "de", TEXTS.de.nameExample],
  ]) {
    const app = await openPage({ page: page({ language }), navigator, respond: accept });
    assert.equal(app.element("name").placeholder, example);
    assert.equal(app.element("name").value, "");
    assert.equal(app.view().hint, "");
  }
});

test("a device that is subscribed without a name is asked for one", async () => {
  const unnamed = () => [200, { ok: true }];
  for (const [navigator, offered] of [[{}, ""], [chromiumOn("Pixel 7"), "Pixel 7"]]) {
    const answers = [unnamed()];
    const app = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", navigator, respond: () => answers.shift() });
    // It stays subscribed, and a name to start with can be saved at once.
    assert.deepEqual(app.view(), { status: texts.enabled, hint: texts.nameMissing, enable: false, disable: true, test: true, name: true, saveName: offered !== "", code: false });
    assert.equal(app.element("name").value, offered);

    await app.element("name").type("Küche");
    answers.push([200, { ok: true, name: "Küche" }]);
    await app.element("save-name").click();
    assert.equal(app.state.requests[1].body.name, "Küche");
    assert.equal(app.view().hint, texts.nameSaved);
    assert.equal(app.view().saveName, false);
  }
});

test("the name of a new registration comes back the way the server stored it", async () => {
  const app = await openPage({ page: page(), respond: () => [201, { ok: true, name: "Tablet" }] });
  await app.element("name").type("  Tablet  ");
  // Not subscribed yet: the name goes along with the registration, there is nothing to save.
  assert.equal(app.view().saveName, false);
  await app.element("enable").click();
  assert.equal(app.element("name").value, "Tablet");
  assert.deepEqual(app.view(), { status: texts.enabled, hint: "", enable: false, disable: true, test: true, name: true, saveName: false, code: false });

  // After disabling, the field keeps the name for the next registration.
  const answers = [[200, { ok: true, name: "Tablet" }], [200, { ok: true }], [201, { ok: true, name: "Tablet" }]];
  const again = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: () => answers.shift() });
  await again.element("disable").click();
  assert.deepEqual(again.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: false });
  assert.equal(again.element("name").value, "Tablet");
  await again.element("enable").click();
  assert.equal(again.state.requests.at(-1).body.name, "Tablet");
  assert.equal(again.view().saveName, false);
});

test("the test button asks the server for a notification to this device", async () => {
  const subscription = createBrowserSubscription();
  const answers = [refresh(), [200, { ok: true }]];
  const app = await openPage({ page: page(), subscription, permission: "granted", respond: () => answers.shift() });
  await app.element("test").click();
  assert.deepEqual(app.state.requests.at(-1), {
    path: "test",
    body: { endpoint: subscription.endpoint },
    headers: { "Content-Type": "application/json" },
  });
  assert.deepEqual(app.view(), { status: texts.enabled, hint: texts.testSent, enable: false, disable: true, test: true, name: true, saveName: false, code: false });

  // What the push service or the server refused is said, and the device stays subscribed.
  answers.push([502, { error: "push service answered HTTP 403" }]);
  await app.element("test").click();
  assert.equal(app.view().hint, `${texts.failed} push service answered HTTP 403`);
  answers.push([429, { error: "too many requests, try again later", reason: "too-many-requests" }]);
  await app.element("test").click();
  assert.equal(app.view().hint, texts.reasons["too-many-requests"]);
  assert.equal(app.view().status, texts.enabled);
  assert.equal(app.view().test, true);
  assert.equal(app.state.subscription, subscription);

  // A failed request, as without a network, leaves everything as it is.
  const offline = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: (path) => {
    if (path === "test") {
      throw new TypeError("Failed to fetch");
    }
    return refresh();
  } });
  await offline.element("test").click();
  assert.equal(offline.view().hint, `${texts.failed} Failed to fetch`);
  assert.equal(offline.view().test, true);
  assert.equal(offline.element("test").disabled, false);
});

test("a button does nothing while its own request runs", async () => {
  let tests = 0;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const app = await openPage({
    page: page(),
    subscription: createBrowserSubscription(),
    permission: "granted",
    respond: async (path) => {
      tests += path === "test" ? 1 : 0;
      if (path === "test" && tests === 2) {
        await held;
      }
      return refresh();
    },
  });
  // An earlier test left its confirmation on the page.
  await app.element("test").click();
  assert.equal(app.view().hint, texts.testSent);

  const first = app.element("test").click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.element("test").disabled, true);
  // While the new request runs, the page does not claim anything about it yet.
  assert.equal(app.view().hint, "");
  // A second tap in the meantime sends nothing.
  await app.element("test").click();
  assert.equal(app.state.requests.filter(({ path }) => path === "test").length, 2);
  release();
  await first;
  assert.equal(app.element("test").disabled, false);
  assert.equal(app.view().hint, texts.testSent);
});

test("a subscription that the push service gave up is given up in the browser too", async () => {
  const subscription = createBrowserSubscription();
  const answers = [[200, { ok: true, name: "Tablet" }], [410, { error: "subscription has expired", reason: "expired" }]];
  const app = await openPage({ page: page({ codeRequired: true }), subscription, permission: "granted", respond: () => answers.shift() });
  await app.element("test").click();
  // Otherwise the browser would hand the dead subscription out again.
  assert.deepEqual(app.state.unsubscribed, [subscription.endpoint]);
  assert.deepEqual(app.view(), { status: texts.disabled, hint: texts.reasons.expired, enable: true, disable: false, test: false, name: true, saveName: false, code: true });

  // "Enable" makes a new subscription. The server removed the entry, so the device counts as new.
  app.element("code").value = CODE;
  answers.push([201, { ok: true, name: "Tablet" }]);
  await app.element("enable").click();
  const { body } = app.state.requests.at(-1);
  assert.notEqual(body.subscription.endpoint, subscription.endpoint);
  assert.equal(body.code, CODE);
  assert.equal(body.name, "Tablet");
  assert.equal(app.view().status, texts.enabled);
});

test("a device the server no longer knows is brought back before a test or a new name", async () => {
  const notRegistered = () => [404, { error: "device is not registered", reason: "not-registered" }];

  // Without a registration code the page registers the device like on a visit and tries again.
  const subscription = createBrowserSubscription();
  let answers = [refresh(), notRegistered(), accept(), [200, { ok: true }]];
  const app = await openPage({ page: page(), subscription, permission: "granted", respond: () => answers.shift() });
  await app.element("test").click();
  assert.deepEqual(app.state.requests.map(({ path }) => path), ["subscribe", "test", "subscribe", "test"]);
  assert.deepEqual(Object.keys(app.state.requests[2].body), ["subscription", "appUrl"]);
  assert.deepEqual(app.view(), { status: texts.enabled, hint: texts.testSent, enable: false, disable: true, test: true, name: true, saveName: false, code: false });

  // A new name survives that: the entry the server made in between has none.
  answers = [[200, { ok: true, name: "Tablet" }], notRegistered(), accept(), [200, { ok: true, name: "Küche" }]];
  const renamed = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: () => answers.shift() });
  await renamed.element("name").type("Küche");
  await renamed.element("save-name").click();
  assert.deepEqual(renamed.state.requests.map(({ path }) => path), ["subscribe", "rename", "subscribe", "rename"]);
  assert.equal(renamed.state.requests[3].body.name, "Küche");
  assert.equal(renamed.element("name").value, "Küche");
  assert.equal(renamed.view().hint, texts.nameSaved);

  // With a registration code the device has to register anew, and the page says so.
  answers = [refresh(), notRegistered(), codeRequired()];
  const coded = await openPage({ page: page({ codeRequired: true }), subscription: createBrowserSubscription(), permission: "granted", respond: () => answers.shift() });
  await coded.element("test").click();
  assert.deepEqual(coded.state.requests.map(({ path }) => path), ["subscribe", "test", "subscribe"]);
  assert.deepEqual(coded.view(), { status: texts.disabled, hint: texts.reasons["code-required"], enable: true, disable: false, test: false, name: true, saveName: false, code: true });

  // A server that still does not know the device after that is not asked a third time.
  answers = [refresh(), notRegistered(), refresh(), notRegistered()];
  const lost = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: () => answers.shift() });
  await lost.element("test").click();
  assert.equal(lost.state.requests.length, 4);
  assert.equal(lost.view().hint, texts.reasons["not-registered"]);
  assert.equal(lost.element("test").disabled, false);
});

test("a blocked device learns of it from a test or a new name as well", async () => {
  for (const control of ["test", "save-name"]) {
    const answers = [[200, { ok: true, name: "Tablet" }], blocked()];
    const app = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: () => answers.shift() });
    await app.element("name").type("Other");
    await app.element(control).click();
    assert.deepEqual(app.view(), { status: texts.blocked, hint: "", ...NOTHING_OFFERED }, control);
  }
});

test("a browser that lost its subscription shows the device as not subscribed", async () => {
  const answers = [refresh()];
  const app = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: () => answers.shift() });
  // As after the permission was taken away in the settings while the page was open.
  app.state.subscription = null;
  await app.element("test").click();
  assert.equal(app.state.requests.length, 1);
  assert.deepEqual(app.view(), { status: texts.disabled, hint: "", enable: true, disable: false, test: false, name: true, saveName: false, code: false });
});

const SEEN_KEY = "web-push-seen:/push/";
// Noon of a day before today.
const noon = (daysAgo) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 12).getTime();
};
const message = (id, extra = {}) => ({ id, at: new Date(noon(1)).toISOString(), title: `Title ${id}`, ...extra });

/** A page with a list. `server.messages` is what the server has for the device; `server.answer` replaces its answer. */
async function openList({ messages = [], answer, name = NAME, ...options } = {}) {
  const server = { messages, answer };
  const subscription = options.subscription ?? createBrowserSubscription();
  const app = await openPage({
    page: page({ history: true, ...options.texts }),
    permission: "granted",
    ...options,
    subscription,
    respond: (path, body) => {
      if (path === "messages") {
        return server.answer ? server.answer(body) : [200, { ok: true, messages: server.messages, badge: server.badge }];
      }
      return options.respond ? options.respond(path, body) : [200, { ok: true, name }];
    },
  });
  // The answer to the list arrives after the one to the visit.
  await app.settle();
  return { app, server, subscription };
}

const paths = (app) => app.state.requests.map(({ path }) => path);

test("a subscribed device sees its last messages, with its settings folded away", async () => {
  const today = new Date();
  const { app, subscription } = await openList({
    messages: [
      message("c", { at: today.toISOString(), title: "Alarm", body: "Cellar\nWater", url: "/dashboard" }),
      message("b", { title: "<b>Door</b>", url: "https://status.example/?a=1" }),
      message("a", { at: new Date(noon(400)).toISOString() }),
    ],
  });
  assert.deepEqual(app.state.requests[1], {
    path: "messages",
    body: { endpoint: subscription.endpoint, auth: subscription.toJSON().keys.auth },
    headers: { "Content-Type": "application/json" },
  });
  const time = (date) => date.toLocaleTimeString("de", { hour: "2-digit", minute: "2-digit" });
  const longAgo = new Date(noon(400)).toLocaleDateString("de", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  // Nothing is new on the first visit: there was no list before.
  assert.deepEqual(app.messages(), [
    ["Heute", [{ title: "Alarm", body: "Cellar\nWater", time: time(today), href: "https://nodered.example/dashboard", isNew: false }]],
    ["Gestern", [{ title: "<b>Door</b>", body: undefined, time: "12:00", href: "https://status.example/?a=1", isNew: false }]],
    [longAgo, [{ title: "Title a", body: undefined, time: "12:00", href: undefined, isNew: false }]],
  ]);
  assert.deepEqual(app.frame(), { note: "", intro: false, settingsTitle: true, settingsOpen: false });
  assert.equal(app.element("status").className, "on");
  assert.equal(app.view().status, texts.enabled);
});

test("an address that leads nowhere is no link", async () => {
  const urls = ["", undefined, "javascript:alert(1)", "data:text/html,x", "mailto:admin@example.invalid", "https://", "/push/", "https://nodered.example/push/", 5];
  const { app } = await openList({ messages: urls.map((url, index) => message(`m${index}`, { url })) });
  const [[, shown]] = app.messages();
  assert.deepEqual(shown.map(({ href }) => href), [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "https://nodered.example/push/5"]);
});

test("a device without messages is told so", async () => {
  const { app } = await openList();
  assert.deepEqual(app.messages(), []);
  assert.equal(app.frame().note, texts.noMessages);
});

test("what came since the last visit is marked as new until the page is opened again", async () => {
  const storage = createStorage();
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => message(id));
  await openList({ storage, messages: [a] });
  assert.equal(storage.getItem(SEEN_KEY), ",a");

  const { app, server } = await openList({ storage, messages: [b, a] });
  const titles = () => app.messages().map(([heading, group]) => [heading, group.map(({ title, isNew }) => [title, isNew])]);
  assert.deepEqual(titles(), [[texts.newMessages, [["Title b", true]]], ["Gestern", [["Title a", false]]]]);
  // Below that heading the day is not known otherwise.
  assert.equal(app.messages()[0][1][0].time, "Gestern, 12:00");

  // What arrives while a person looks joins the new ones, and nothing loses its mark.
  server.messages = [c, b, a];
  await app.tick();
  assert.deepEqual(titles(), [[texts.newMessages, [["Title c", true], ["Title b", true]]], ["Gestern", [["Title a", false]]]]);

  // In the background the page asks for nothing.
  const requests = app.state.requests.length;
  await app.leave();
  server.messages = [d, c, b, a];
  await app.tick();
  assert.equal(app.state.requests.length, requests);
  await app.comeBack();
  assert.deepEqual(titles(), [[texts.newMessages, [["Title d", true]]], ["Gestern", [["Title c", false], ["Title b", false], ["Title a", false]]]]);

  // An empty list was a list: the first message after it is new.
  const fresh = createStorage();
  await openList({ storage: fresh });
  const { app: later } = await openList({ storage: fresh, messages: [a] });
  assert.equal(later.messages()[0][0], texts.newMessages);
  // A browser without storage knows for as long as the page is open.
  const { app: forgetful, server: other } = await openList({ storage: null, messages: [a] });
  assert.equal(forgetful.messages()[0][0], "Gestern");
  other.messages = [b, a];
  await forgetful.tick();
  assert.equal(forgetful.messages()[0][0], texts.newMessages);
});

test("the page asks for new messages every 15 seconds and leaves a list that is the same alone", async () => {
  const { app, server } = await openList({ messages: [message("a")] });
  assert.deepEqual(app.timers.map(({ ms }) => ms), [15_000]);
  const drawn = app.element("message-list").children;
  await app.tick();
  assert.deepEqual(paths(app), ["subscribe", "messages", "messages"]);
  assert.equal(app.element("message-list").children, drawn);

  // Without a network the list stays, and the page says what is wrong with it.
  server.answer = () => { throw new TypeError("Failed to fetch"); };
  await app.tick();
  assert.equal(app.frame().note, texts.messagesFailed);
  assert.equal(app.messages().length, 1);
  assert.equal(app.view().hint, "");
  server.answer = undefined;
  await app.tick();
  assert.equal(app.frame().note, "");

  // A login page in place of the server is no list either.
  server.answer = () => [200, {}];
  await app.tick();
  assert.equal(app.frame().note, texts.messagesFailed);
  assert.equal(app.messages().length, 1);
});

test("an answer that a later one has overtaken is not shown", async () => {
  for (const late of [[200, { ok: true, messages: [message("a")] }], [500, { error: "messages could not be read" }]]) {
    const { app, server } = await openList({ messages: [message("a")] });
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    server.answer = () => held;
    await app.tick();
    server.answer = undefined;
    server.messages = [message("b"), message("a")];
    await app.tick();
    assert.equal(app.messages()[0][0], texts.newMessages);
    release(late);
    await app.settle();
    assert.equal(app.frame().note, "");
    assert.equal(app.messages().length, 2);
  }
});

test("the settings stay open where there is something to do", async () => {
  const whole = { note: "", intro: true, settingsTitle: false, settingsOpen: true };
  // A page without a list, a device that is not subscribed, and one that was refused.
  const plain = await openPage({ page: page(), subscription: createBrowserSubscription(), permission: "granted", respond: refresh });
  assert.deepEqual(plain.frame(), whole);
  assert.equal(plain.messages(), null);
  assert.deepEqual(paths(plain), ["subscribe"]);
  const fresh = await openPage({ page: page({ history: true }), respond: accept });
  assert.deepEqual(fresh.frame(), whole);
  assert.equal(fresh.element("status").className, "");
  await fresh.tick();
  await fresh.leave();
  await fresh.comeBack();
  assert.equal(fresh.state.requests.length, 0);

  // A device without a name is asked for one. It has its list already.
  const { app: unnamed } = await openList({ name: "", messages: [message("a")] });
  assert.equal(unnamed.frame().settingsOpen, true);
  assert.equal(unnamed.messages().length, 1);

  // Whoever has just subscribed finds the list, and the settings are still where they were.
  const { app } = await openList({ messages: [] });
  await app.element("disable").click();
  assert.deepEqual(app.frame(), { ...whole, note: texts.noMessages });
  assert.equal(app.messages(), null);
  await app.element("enable").click();
  await app.settle();
  assert.deepEqual(app.messages(), []);
  assert.deepEqual(app.frame(), { note: texts.noMessages, intro: false, settingsTitle: true, settingsOpen: true });
  assert.equal(paths(app).at(-1), "messages");
});

test("a test from the page shows up in the list", async () => {
  const { app, server } = await openList({ messages: [] });
  server.messages = [message("a", { title: "Haus" })];
  await app.element("test").click();
  await app.settle();
  assert.deepEqual(paths(app), ["subscribe", "messages", "test", "messages"]);
  assert.equal(app.messages()[0][1][0].title, "Haus");
  assert.equal(app.view().hint, texts.testSent);
});

test("a device that was blocked or removed in the meantime learns of it from the list", async () => {
  const { app, server } = await openList({ messages: [message("a")] });
  server.answer = blocked;
  await app.tick();
  assert.deepEqual(app.view(), { status: texts.blocked, hint: "", ...NOTHING_OFFERED });
  assert.equal(app.messages(), null);

  // Removed: the next time the page is opened, it registers the device again like any visit.
  const { app: removed, server: other } = await openList({ messages: [message("a")] });
  const answers = [[404, { error: "device is not registered", reason: "not-registered" }]];
  other.answer = () => answers.shift() || [200, { ok: true, messages: [] }];
  await removed.comeBack();
  await removed.settle();
  assert.deepEqual(paths(removed), ["subscribe", "messages", "messages", "subscribe", "messages"]);
  assert.deepEqual(removed.messages(), []);

  // The timer alone does not: whoever removed the device wants it gone.
  answers.push([404, { error: "device is not registered", reason: "not-registered" }]);
  await removed.tick();
  assert.equal(paths(removed).at(-1), "messages");
  assert.equal(removed.frame().note, texts.messagesFailed);
});

test("days and times are written the way the device does, in the language of the page", async () => {
  const at = new Date(noon(3)).toISOString();
  for (const [language, languages, locale] of [["en", ["en-GB", "de"], "en-GB"], ["en", ["de-AT", "en-US"], "en-US"], ["de", ["fr"], "de"], ["de", undefined, "de"]]) {
    const { app } = await openList({ messages: [message("a", { at })], texts: { language }, navigator: { languages } });
    const [[heading, [{ time }]]] = app.messages();
    assert.equal(time, new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }));
    assert.ok(heading.startsWith(new Date(at).toLocaleDateString(locale, { weekday: "long" })), heading);
  }
});

const CROSS = { className: "delete", text: "\u00d7", label: texts.deleteMessage };
const QUESTION = { className: "delete asking", text: texts.deleteNow, label: texts.deleteNow };
const shown = ({ button }) => ({ className: button.className, text: button.textContent, label: button.attributes["aria-label"] });
const OPEN = "translateX(-96px)";
const isOpen = ({ button, card }) => button.className === "delete asking" && card.style.transform === OPEN;
const isClosed = ({ button, card }) => button.className === "delete" && card.style.transform === "" && card.className === "message-card";
const titlesOf = (app) => app.messages().flatMap(([, group]) => group.map(({ title }) => title));

test("a message is deleted with a second tap on its button", async () => {
  const { app, server, subscription } = await openList({ messages: [message("c"), message("b"), message("a")] });
  const { button, card, failed } = app.deletion("Title b");
  assert.equal(button.type, "button");
  assert.deepEqual(shown({ button }), CROSS);
  assert.equal(failed.hidden, true);

  // The first tap only asks: what is deleted does not come back.
  await button.click();
  assert.deepEqual(shown({ button }), QUESTION);
  // The message makes room for the button.
  assert.equal(card.style.transform, OPEN);
  assert.deepEqual(paths(app), ["subscribe", "messages"]);
  // The finger of the second tap comes down on the button itself.
  app.touch(button);
  await button.click();
  assert.deepEqual(app.state.requests.at(-1), {
    path: "delete-message",
    body: { endpoint: subscription.endpoint, auth: subscription.toJSON().keys.auth, id: "b" },
    headers: { "Content-Type": "application/json" },
  });
  // Gone at once, without another request for the list.
  assert.deepEqual(titlesOf(app), ["Title c", "Title a"]);
  assert.deepEqual(paths(app), ["subscribe", "messages", "delete-message"]);

  // The next one starts with the question again.
  server.messages = [message("c"), message("a")];
  await app.deletion("Title c").button.click();
  assert.deepEqual(titlesOf(app), ["Title c", "Title a"]);
  await app.deletion("Title c").button.click();
  await app.deletion("Title a").button.click();
  await app.deletion("Title a").button.click();
  assert.deepEqual(app.messages(), []);
  assert.equal(app.frame().note, texts.noMessages);
});

test("only one message asks at a time, and anything else takes the question back", async () => {
  const { app } = await openList({ messages: [message("b"), message("a")] });
  const [first, second] = ["Title b", "Title a"].map((title) => app.deletion(title));
  await first.button.click();
  // Straight to the next one, as a screen reader does without a touch on the page.
  await second.button.click();
  assert.deepEqual([shown(first), shown(second)], [CROSS, QUESTION]);
  app.touch();
  assert.deepEqual(shown(second), CROSS);
  app.touch();
  await first.button.click();
  await second.button.blur();
  assert.deepEqual(shown(first), QUESTION);
  await first.button.blur();
  assert.deepEqual(shown(first), CROSS);
  assert.deepEqual(paths(app), ["subscribe", "messages"]);
});

test("a message that could not be deleted stays and says so", async () => {
  const failures = [
    () => { throw new TypeError("Failed to fetch"); },
    () => [500, { error: "message could not be deleted" }],
    () => [404, { error: "device is not registered", reason: "not-registered" }],
    // A login page in place of the server.
    () => [200, null],
  ];
  const { app } = await openList({
    messages: [message("b"), message("a")],
    respond: (path) => (path === "delete-message" ? (failures.shift() || (() => [200, { ok: true }]))() : refresh()),
  });
  const { button, failed } = app.deletion("Title b");
  assert.equal(failed.textContent, texts.deleteFailed);
  while (failures.length > 0) {
    await button.click();
    await button.click();
    assert.equal(failed.hidden, false);
    assert.deepEqual(shown({ button }), CROSS);
    assert.deepEqual(titlesOf(app), ["Title b", "Title a"]);
  }
  assert.equal(app.deletion("Title a").failed.hidden, true);
  assert.equal(app.view().hint, "");
  await button.click();
  const again = button.click();
  // The old answer does not stand there while the new one is under way.
  assert.equal(failed.hidden, true);
  await again;
  assert.deepEqual(titlesOf(app), ["Title a"]);
});

test("a blocked device learns of it when it deletes a message", async () => {
  const { app } = await openList({ messages: [message("a")], respond: (path) => (path === "delete-message" ? blocked() : refresh()) });
  const { button } = app.deletion("Title a");
  await button.click();
  await button.click();
  assert.deepEqual(app.view(), { status: texts.blocked, hint: "", ...NOTHING_OFFERED });
  assert.equal(app.messages(), null);
});

test("a deleted message does not come back with an answer that was under way", async () => {
  const { app, server } = await openList({ messages: [message("b"), message("a")] });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  server.answer = () => held;
  await app.tick();
  const { button } = app.deletion("Title b");
  await button.click();
  await button.click();
  release([200, { ok: true, messages: [message("b"), message("a")] }]);
  await app.settle();
  assert.deepEqual(titlesOf(app), ["Title a"]);

  // Nor does it count as new, or keep the others from being new.
  server.answer = undefined;
  server.messages = [message("c"), message("a")];
  await app.tick();
  assert.deepEqual(app.messages().map(([heading, group]) => [heading, group.map(({ title }) => title)]), [[texts.newMessages, ["Title c"]], ["Gestern", ["Title a"]]]);
});

test("a message is deleted once, however often its button is tapped", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { app } = await openList({ messages: [message("a")], respond: (path) => (path === "delete-message" ? held : refresh()) });
  const { button } = app.deletion("Title a");
  await button.click();
  const first = button.click();
  await app.settle();
  // Neither another tap nor the focus that moves on changes anything meanwhile.
  await button.click();
  await button.blur();
  assert.deepEqual(shown({ button }), QUESTION);
  assert.equal(paths(app).filter((path) => path === "delete-message").length, 1);
  release([200, { ok: true }]);
  await first;
  assert.deepEqual(app.messages(), []);
});

test("a short swipe to the left shows the button that deletes the message", async () => {
  const { app } = await openList({ messages: [message("b"), message("a")] });
  const first = app.deletion("Title b");
  assert.ok(isClosed(first));
  // The message follows the finger from where it is clear that this is a swipe.
  const { go, lift } = app.finger(first.card, [[-5], [-10]], { end: null });
  assert.equal(first.card.className, "message-card swiping");
  go(-40);
  assert.equal(first.card.style.transform, "translateX(-30px)");
  assert.deepEqual(shown(first), QUESTION);
  go(-60);
  await lift();
  assert.ok(isOpen(first));
  assert.equal(first.card.className, "message-card");
  assert.deepEqual(paths(app), ["subscribe", "messages"]);

  // The next one that opens closes it.
  const second = app.deletion("Title a");
  await app.finger(second.card, [[-10], [-60]]).done;
  assert.ok(isClosed(first));
  assert.ok(isOpen(second));
  await second.button.click();
  assert.equal(app.state.requests.at(-1).body.id, "a");
  assert.deepEqual(titlesOf(app), ["Title b"]);
});

test("a long swipe to the left deletes the message at once", async () => {
  const { app } = await openList({ messages: [message("c"), message("b"), message("a")] });
  const { button, card } = app.deletion("Title b");
  // Half of the width is 170 pixels, and the swipe counts from its tenth.
  const { go, lift } = app.finger(card, [[-10], [-180]], { end: null });
  assert.equal(button.className, "delete asking");
  // The button says that the message goes when the finger is lifted now ...
  go(-181);
  assert.equal(button.className, "delete asking far");
  // ... and that it stays when the finger goes back.
  go(-100);
  assert.equal(button.className, "delete asking");
  go(-900);
  // Not farther than out of its place.
  assert.equal(card.style.transform, "translateX(-340px)");
  go(-250);
  assert.deepEqual(paths(app), ["subscribe", "messages"]);
  await lift();
  assert.deepEqual(app.state.requests.at(-1).path, "delete-message");
  assert.equal(app.state.requests.at(-1).body.id, "b");
  assert.deepEqual(titlesOf(app), ["Title c", "Title a"]);

  // Also in two steps, from the button on.
  const next = app.deletion("Title c");
  await app.finger(next.card, [[-10], [-60]]).done;
  await app.finger(next.card, [[-10], [-90]]).done;
  assert.deepEqual(titlesOf(app), ["Title a"]);
});

test("a swipe that is no swipe to the left leaves the message where it is", async () => {
  const { app } = await openList({ messages: [message("a")] });
  const only = app.deletion("Title a");
  const swipes = {
    "too short": [[-9]],
    "to the right": [[10], [80]],
    "down": [[-9, 12], [-12, 30], [-60, 70]],
    "back again": [[-10], [-80], [-25]],
    "hardly started": [[-10], [-33]],
  };
  for (const [name, points] of Object.entries(swipes)) {
    await app.finger(only.card, points).done;
    assert.ok(isClosed(only), name);
  }
  // To the right there is nothing, so nothing begins.
  const right = app.finger(only.card, [[10], [80]], { end: null });
  assert.ok(isClosed(only));
  await right.lift();
  // The browser scrolls, or a second finger comes down.
  await app.finger(only.card, [[-10], [-300]], { end: "pointercancel" }).done;
  assert.ok(isClosed(only));
  const first = app.finger(only.card, [[-10], [-60]], { end: null });
  app.finger(only.card, [[-10], [-300]], { pointerId: 2, isPrimary: false });
  assert.equal(only.card.style.transform, "translateX(-50px)");
  await first.lift();
  assert.ok(isOpen(only));
  app.touch();
  // A mouse has the button for it, and marks text.
  await app.finger(only.card, [[-10], [-300]], { pointerType: "mouse" }).done;
  assert.ok(isClosed(only));
  assert.deepEqual(paths(app), ["subscribe", "messages"]);
});

test("a message that is open closes with a swipe to the right or a tap, which opens no link", async () => {
  const { app } = await openList({ messages: [message("b"), message("a")] });
  const [first, second] = ["Title b", "Title a"].map((title) => app.deletion(title));
  assert.equal(await app.tap(first.card), true);
  const open = async () => {
    await app.finger(first.card, [[-10], [-60]]).done;
    assert.ok(isOpen(first));
  };

  await open();
  // Where the browser reports a click after a swipe, it is none.
  assert.equal(first.card.dispatch("click", { detail: 1 }).defaultPrevented, true);
  await app.finger(first.card, [[10], [20]]).done;
  assert.ok(isOpen(first), "hardly moved");
  await app.finger(first.card, [[10], [40]]).done;
  assert.ok(isClosed(first));

  await open();
  // Not farther to the right than its place.
  const { lift } = app.finger(first.card, [[10], [300]], { end: null });
  assert.equal(first.card.style.transform, "");
  await lift();
  assert.ok(isClosed(first));

  for (const options of [{}, { pointerType: "mouse" }]) {
    await open();
    assert.equal(await app.tap(first.card, options), false);
    assert.ok(isClosed(first));
    await open();
    assert.equal(await app.tap(second.card, options), false);
    assert.ok(isClosed(first));
    assert.equal(await app.tap(second.card, options), true);
  }

  // The keyboard opens the link whatever a finger did before.
  await open();
  assert.equal(second.card.dispatch("click", { detail: 0 }).defaultPrevented, false);
});

test("a message that a swipe could not delete comes back and says so", async () => {
  let release;
  const { app } = await openList({
    messages: [message("a")],
    respond: (path) => (path === "delete-message" ? new Promise((resolve) => { release = resolve; }) : refresh()),
  });
  const only = app.deletion("Title a");
  await app.finger(only.card, [[-10], [-250]]).done;
  assert.equal(only.card.style.transform, "translateX(-340px)");
  // Another finger changes nothing while the answer is under way.
  await app.finger(only.card, [[-10], [-250]]).done;
  assert.equal(only.card.style.transform, "translateX(-340px)");
  assert.equal(paths(app).filter((path) => path === "delete-message").length, 1);
  release([500, { error: "message could not be deleted" }]);
  await app.settle();
  assert.ok(isClosed(only));
  assert.equal(only.failed.hidden, false);
  assert.deepEqual(titlesOf(app), ["Title a"]);
});

test("the button that a swipe has shown takes the finger itself, not only a click", async () => {
  let release;
  const { app } = await openList({
    messages: [message("a")],
    respond: (path) => (path === "delete-message" ? new Promise((resolve) => { release = resolve; }) : refresh()),
  });
  const only = app.deletion("Title a");
  const deletions = () => paths(app).filter((path) => path === "delete-message").length;
  const finger = { clientX: 300, clientY: 200, pointerType: "touch", pointerId: 1, isPrimary: true };
  const press = async (down = {}, up = {}) => {
    only.button.dispatch("pointerdown", { ...finger, ...down });
    app.touch(only.button);
    only.button.dispatch("pointerup", { ...finger, ...down, ...up });
    await app.settle();
  };
  // Where the message is closed, as for a screen reader, the click that follows opens it.
  await press();
  assert.ok(isClosed(only));
  await only.button.click();
  assert.ok(isOpen(only));

  // A finger that slides off, a second one, and a mouse, which always brings its click.
  await press({}, { clientX: 290 });
  await press({}, { clientY: 210 });
  await press({ isPrimary: false });
  await press({ pointerType: "mouse" });
  assert.equal(deletions(), 0);
  assert.ok(isOpen(only));

  await press({}, { clientX: 296, clientY: 204 });
  assert.equal(deletions(), 1);
  await press();
  // The click of the same tap.
  await only.button.click();
  assert.equal(deletions(), 1);
  release([200, { ok: true }]);
  await app.settle();
  assert.deepEqual(app.messages(), []);
});

/** A browser that can take the number off the icon of the app. `calls` counts how often it did. */
function badgeNavigator({ fail = false } = {}) {
  const badge = { calls: 0 };
  badge.navigator = {
    clearAppBadge: () => {
      badge.calls += 1;
      return fail ? Promise.reject(new Error("no")) : Promise.resolve();
    },
  };
  return badge;
}

test("a look at the list takes the number off the icon of the app", async () => {
  const badge = badgeNavigator();
  const { app, server } = await openList({ messages: [message("a")], navigator: badge.navigator });
  // Not for a number that belongs to a flow, which the server does not name.
  assert.equal(badge.calls, 0);
  server.badge = 0;
  await app.tick();
  assert.equal(badge.calls, 1);
  // The number of a message can arrive after the list that has it, so every answer counts.
  await app.tick();
  assert.equal(badge.calls, 2);
  await app.leave();
  await app.tick();
  assert.equal(badge.calls, 2);
  await app.comeBack();
  assert.equal(badge.calls, 3);

  // A browser that refuses, or knows no such number, shows the list all the same.
  for (const navigator of [badgeNavigator({ fail: true }).navigator, {}]) {
    const other = await openList({ messages: [message("a")], navigator, answer: () => [200, { ok: true, messages: [message("a")], badge: 0 }] });
    assert.deepEqual(titlesOf(other.app), ["Title a"]);
    assert.equal(other.app.view().hint, "");
  }
});

test("a page that has no list any more takes the last number off the icon once", async () => {
  const badge = badgeNavigator();
  const { storage } = (await openList({ messages: [message("a")] })).app;
  const visit = (stored) => openPage({
    page: page(), permission: "granted", subscription: createBrowserSubscription(), storage: stored, navigator: badge.navigator, respond: refresh,
  });
  await visit(storage);
  assert.equal(badge.calls, 1);
  assert.equal(storage.items.has(SEEN_KEY), false);
  await visit(storage);
  assert.equal(badge.calls, 1);
  // Where there never was a list, a number can only be the one of a flow.
  await visit(createStorage());
  assert.equal(badge.calls, 1);
});

const ORIGIN = "https://nodered.example";
const onHomeScreen = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)", platform: "iPhone", standalone: true };

/** The page that a frame has loaded, as the page script gets to see it. */
function loadedPage({ colorScheme = "normal", meta } = {}) {
  const listeners = [];
  return {
    documentElement: { colorScheme },
    querySelector: (selector) => (selector === 'meta[name="color-scheme"]' && meta !== undefined ? { content: meta } : null),
    addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture }),
    /** A click on something in the page, inside a link or not. */
    click(link) {
      const event = { target: { closest: (selector) => (selector === "a[href]" ? link ?? null : null) } };
      listeners.filter(({ type, capture }) => type === "click" && capture === true).forEach(({ listener }) => listener(event));
    },
  };
}

/** The frame has loaded a page of this server, or with `document` null one that it does not show. */
function load(frame, address, document = loadedPage()) {
  frame.contentDocument = document;
  frame.contentWindow = {
    get location() {
      if (document === null) {
        throw new Error("another origin");
      }
      return { href: address };
    },
  };
  frame.dispatch("load");
  return document;
}

/** The app on the home screen with one message that has a target, and that message opened. */
async function openTarget({ url = "/dashboard", ...options } = {}) {
  const { app, server } = await openList({ navigator: onHomeScreen, messages: [message("a", { url }), message("b")], ...options });
  const followed = await app.tap(app.deletion("Title a").card, { button: 0 });
  return { app, server, followed };
}

test("in the app, the page of a message opens below a line that leads back to the list", async () => {
  const { app, followed } = await openTarget();
  assert.equal(followed, false);
  const frame = app.viewer();
  assert.equal(frame.src, `${ORIGIN}/dashboard`);
  assert.equal(frame.title, "Title a");
  assert.equal(app.element("viewer-back").focused.preventScroll, true);
  assert.equal(app.element("viewer-browser").href, `${ORIGIN}/dashboard`);
  load(frame, `${ORIGIN}/dashboard`);
  assert.deepEqual(app.state.left, []);

  // The list behind it is not loaded: nobody sees it, and the server would take the messages for seen.
  const asked = app.state.requests.length;
  await app.tick();
  await app.leave();
  await app.comeBack();
  assert.equal(app.state.requests.length, asked);

  await app.element("viewer-back").click();
  await app.settle();
  assert.equal(app.viewer(), null);
  assert.equal(app.deletion("Title a").card.children[0].focused.preventScroll, true);
  assert.deepEqual(paths(app).slice(asked), ["messages"]);
  assert.equal(app.history.at, 0);

  // Opened again, it is as before, and nothing has piled up in the history.
  await app.tap(app.deletion("Title a").card, { button: 0 });
  assert.equal(app.viewer().src, `${ORIGIN}/dashboard`);
  assert.equal(app.history.length, 2);

  const html = renderIndexHtml(page({ language: "de" }));
  assert.match(html, /<section id="viewer" hidden>\s*<div class="viewer-bar">\s*<button id="viewer-back" type="button">‹ Zurück<\/button>\s*<a id="viewer-browser" href="">Im Browser öffnen<\/a>/);
});

test("only a keyboard gets a ring around what has the focus in the page of a message", async () => {
  const { app } = await openTarget();
  const back = app.element("viewer-back");
  const link = () => app.deletion("Title a").card.children[0];
  assert.equal(back.style.outline, "none");
  // Whoever goes on with a keyboard sees where the focus is.
  await back.blur();
  assert.equal(back.style.outline, "");
  await app.history.go(-1);
  assert.equal(link().style.outline, "none");
  await link().blur();
  assert.equal(link().style.outline, "");

  app.deletion("Title a").card.dispatch("click", { detail: 0, target: link() });
  assert.notEqual(app.viewer(), null);
  assert.equal(back.style.outline, "");
  await back.click();
  assert.equal(link().focused.preventScroll, true);
  assert.equal(link().style.outline, "");
});

test("one step back in the history leads from the page of a message to the list", async () => {
  const { app } = await openTarget();
  const asked = app.state.requests.length;
  await app.history.go(-1);
  await app.settle();
  assert.equal(app.viewer(), null);
  assert.deepEqual(paths(app).slice(asked), ["messages"]);
  // Any other step finds the list and leaves it alone.
  await app.history.go(1);
  assert.equal(app.viewer(), null);
  assert.equal(paths(app).length, asked + 1);
});

test("the way back leads to the list at once, also after links were followed in the page", async () => {
  const { app } = await openTarget();
  const frame = app.viewer();
  load(frame, `${ORIGIN}/dashboard`);
  // A link in the frame is a step of the window, but not one of the app.
  app.history.pushState();
  load(frame, `${ORIGIN}/dashboard/2`);
  await app.element("viewer-back").click();
  await app.settle();
  assert.equal(app.viewer(), null);
  assert.equal(app.history.at, 2);
});

test("a browser tab opens the page of a message itself, and so does the app with another server", async () => {
  const inTab = await openTarget({ navigator: {} });
  assert.equal(inTab.followed, true);
  assert.equal(inTab.app.viewer(), null);
  for (const url of ["https://status.example/", "http://nodered.example/dashboard", "https://nodered.example:8443/dashboard"]) {
    const { app, followed } = await openTarget({ url });
    assert.equal(followed, true, url);
    assert.equal(app.viewer(), null, url);
  }
  // Whoever asks for a window of its own gets it, where there is a keyboard.
  for (const key of ["ctrlKey", "metaKey", "shiftKey"]) {
    const { app } = await openList({ navigator: onHomeScreen, messages: [message("a", { url: "/dashboard" })] });
    assert.equal(await app.tap(app.deletion("Title a").card, { [key]: true }), true, key);
    assert.equal(app.viewer(), null, key);
  }
});

test("a touch that swipes or closes a message does not open its page", async () => {
  const { app } = await openList({ navigator: onHomeScreen, messages: [message("a", { url: "/dashboard" })] });
  const { card, failed } = app.deletion("Title a");
  await app.finger(card, [[-20], [-80]]).done;
  assert.equal(await app.tap(card), false);
  assert.equal(app.viewer(), null);
  // The text about a failure is no part of the link.
  await app.tap(card, { target: failed });
  assert.equal(app.viewer(), null);
  await app.tap(card);
  assert.notEqual(app.viewer(), null);
});

test("a page that does not let itself be shown in the app opens on its own", async () => {
  const { app } = await openTarget();
  load(app.viewer(), "", null);
  await app.settle();
  assert.equal(app.viewer(), null);
  assert.deepEqual(app.state.left, [`${ORIGIN}/dashboard`]);

  // Later on, for example with a login page of another server: the last page that was shown.
  const { app: other } = await openTarget();
  const frame = other.viewer();
  load(frame, `${ORIGIN}/dashboard`);
  load(frame, `${ORIGIN}/dashboard/2`);
  load(frame, "", null);
  assert.deepEqual(other.state.left, [`${ORIGIN}/dashboard/2`]);
  // A frame that is gone has nothing to say any more, not even while another one is open.
  load(frame, "", null);
  await other.tap(other.deletion("Title a").card, { button: 0 });
  load(frame, "", null);
  assert.notEqual(other.viewer(), null);
  assert.equal(other.state.left.length, 1);
});

test("the browser opens what the frame shows by now", async () => {
  const { app } = await openTarget();
  const link = app.element("viewer-browser");
  const frame = app.viewer();
  // Nothing has been loaded yet.
  frame.contentWindow = { location: { href: "about:blank" } };
  await link.click();
  assert.equal(link.href, `${ORIGIN}/dashboard`);
  load(frame, `${ORIGIN}/dashboard`);
  // The page has changed its address without being loaded anew.
  frame.contentWindow = { location: { href: `${ORIGIN}/dashboard/#/3` } };
  await link.click();
  assert.equal(link.href, `${ORIGIN}/dashboard/#/3`);
  frame.contentWindow = { get location() { throw new Error("another origin"); } };
  await link.click();
  assert.equal(link.href, `${ORIGIN}/dashboard`);
});

test("a page made for a white background gets one, also on a dark device", async () => {
  const { app } = await openTarget();
  const frame = app.viewer();
  const backgroundOf = (options) => {
    load(frame, `${ORIGIN}/dashboard`, loadedPage(options));
    return frame.style.background;
  };
  assert.equal(backgroundOf({ colorScheme: "light dark" }), "transparent");
  assert.equal(backgroundOf({}), "");
  assert.equal(backgroundOf({ meta: "dark light" }), "transparent");
  assert.equal(backgroundOf({ meta: "light" }), "");
});

test("a link to another server leaves the frame", async () => {
  const { app } = await openTarget();
  const document = load(app.viewer(), `${ORIGIN}/dashboard`);
  const targetOf = (link) => {
    document.click(link);
    return link.target;
  };
  assert.equal(targetOf({ origin: "https://status.example", protocol: "https:", target: "" }), "_top");
  assert.equal(targetOf({ origin: "null", protocol: "tel:", target: "" }), "_top");
  assert.equal(targetOf({ origin: ORIGIN, protocol: "https:", target: "" }), "");
  assert.equal(targetOf({ origin: "null", protocol: "javascript:", target: "" }), "");
  assert.equal(targetOf({ origin: "https://status.example", protocol: "https:", target: "_blank" }), "_blank");
  // A link in a drawing (SVG) tells no origin.
  assert.equal(targetOf({ target: "" }), "");
  document.click();
});

test("a tap on a notification leads back to the list and loads it", async () => {
  const { app } = await openTarget();
  const asked = app.state.requests.length;
  await app.notificationTapped();
  assert.equal(app.viewer(), null);
  assert.equal(app.history.at, 0);
  assert.deepEqual(paths(app).slice(asked), ["messages"]);
  // Where the list is open already, it is brought up to date.
  await app.notificationTapped();
  assert.deepEqual(paths(app).slice(asked), ["messages", "messages"]);
  assert.equal(app.history.at, 0);
});
