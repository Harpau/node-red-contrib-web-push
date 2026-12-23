"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { TEXTS } = require("../../lib/client-assets");
const {
  createCertificate,
  deliverPushMessage,
  eventually,
  launchBrowser,
  openPage,
  pushStandIn,
  reasonToSkip,
  startPushService,
} = require("../helpers/browser");
const { APP_TITLE, findNodeRed, startNodeRed } = require("../helpers/node-red-instance");

// The subscription page in a real Chromium, served by a real Node-RED. The
// unit tests run its script and its service worker with stand-ins for the
// whole browser. Here only the push service is one, and it runs on this
// machine: the messages that Node-RED sends to it are the real ones.

const CODE = "k7q2-m9xf-3rtp";
const { en, de } = TEXTS;
const skip = reasonToSkip();

/**
 * Pages of this Node-RED that messages can lead to. For the browser,
 * "localhost" is another server than "127.0.0.1", where the tests are.
 */
function targetPages() {
  const page = (name, y, { html, headers }) => [
    { id: `in-${name}`, type: "http in", z: "tab1", name: "", url: `/${name}`, method: "get", upload: false, swaggerDoc: "", x: 700, y, wires: [[`page-${name}`]] },
    {
      id: `page-${name}`,
      type: "function",
      z: "tab1",
      name: "",
      func: `const elsewhere = "http://localhost:" + msg.req.headers.host.split(":")[1] + "/elsewhere";
msg.headers = { "Content-Type": "text/html", ${headers ?? ""} };
msg.statusCode = msg.headers.Location ? 302 : 200;
msg.payload = \`<!DOCTYPE html><title>${name}</title>${html ?? ""}\`;
return msg;`,
      outputs: 1,
      x: 850,
      y,
      wires: [[`out-${name}`]],
    },
    { id: `out-${name}`, type: "http response", z: "tab1", name: "", statusCode: "", headers: {}, x: 1000, y, wires: [] },
  ];
  return [
    ...page("dashboard", 80, { html: '<a href="/dark">Dark</a> <a href="${elsewhere}">Elsewhere</a>' }),
    ...page("dark", 140, { html: '<meta name="color-scheme" content="dark light">Dark' }),
    ...page("closed", 200, { html: "Closed", headers: '"X-Frame-Options": "DENY"' }),
    ...page("login", 260, { headers: "Location: elsewhere" }),
    ...page("elsewhere", 320, { html: "Elsewhere" }),
  ];
}

test("the subscription page in Chromium", { skip, timeout: 180_000 }, async (t) => {
  const certificate = createCertificate();
  t.after(() => certificate.remove());
  const pushService = await startPushService(certificate);
  t.after(() => pushService.stop());
  const instance = await startNodeRed({
    redJs: findNodeRed(),
    code: CODE,
    language: "auto",
    config: { clickUrl: "/dashboard", pushServices: pushService.host },
    moreNodes: targetPages(),
    env: { NODE_EXTRA_CA_CERTS: certificate.certFile },
  });
  t.after(() => instance.stop());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const origin = `http://127.0.0.1:${instance.port}`;

  // A device that has never seen the page. Its browser can subscribe twice.
  async function newDevice(options) {
    const subscriptions = [pushService.subscribe(), pushService.subscribe()];
    const { context, page, problems } = await openPage(browser, options);
    await context.grantPermissions(["notifications"], { origin });
    await context.addInitScript(pushStandIn, subscriptions.map(({ endpoint, keys }) => ({ endpoint, keys })));
    // Without a window there is no icon to look at, so the calls are counted.
    await context.addInitScript(() => {
      window.clearedBadges = 0;
      Navigator.prototype.clearAppBadge = async () => { window.clearedBadges += 1; };
    });
    return {
      context,
      page,
      problems,
      subscriptions,
      async visit() {
        await page.goto(`${origin}/push/`);
        await page.waitForFunction(() => document.getElementById("status").textContent !== "");
      },
      /** What a person sees: the two lines that the page changes, and what it offers to fill in or press. */
      view: () => page.evaluate(() => ({
        status: document.getElementById("status").textContent,
        hint: document.getElementById("hint").textContent,
        offers: [...document.querySelectorAll("label, button")].filter((element) => element.checkVisibility()).map((element) => element.id),
      })),
      /** Unfolds the settings, which a visit leaves folded away below the list of messages. */
      openSettings: () => page.click("#settings-title"),
      /** The list of messages: `[heading, titles]` for each group. */
      messages: () => page.evaluate(() => [...document.querySelectorAll("#message-list h2")].map((heading) => [
        heading.innerText,
        [...heading.nextElementSibling.querySelectorAll(".message-title")].map((title) => title.innerText),
      ])),
      /** The text of the notifications with this title that the service worker shows. */
      notifications: (title) => page.evaluate(async (wanted) => {
        const registration = await navigator.serviceWorker.ready;
        const shown = await registration.getNotifications();
        return shown.filter((notification) => notification.title === wanted).map((notification) => notification.body);
      }, title),
    };
  }

  const tablet = await newDevice({ locale: "en-US" });

  await t.test("a new device subscribes with the registration code", async () => {
    await tablet.visit();
    const fields = ["name-label", "code-label", "enable"];
    assert.deepEqual(await tablet.view(), { status: en.disabled, hint: "", offers: fields });
    // A computer tells no model: the field is empty and shows an example.
    assert.equal(await tablet.page.inputValue("#name"), "");
    assert.equal(await tablet.page.getAttribute("#name", "placeholder"), en.nameExample);

    await tablet.page.click("#enable");
    await eventually(tablet.view, { status: en.disabled, hint: en.nameMissing, offers: fields });
    assert.equal(await tablet.page.evaluate(() => document.activeElement.id), "name");
    await tablet.page.fill("#name", "Hall tablet");
    await tablet.page.click("#enable");
    await eventually(tablet.view, { status: en.disabled, hint: en.codeMissing, offers: fields });
    await tablet.page.fill("#code", "not-the-code");
    await tablet.page.click("#enable");
    await eventually(tablet.view, { status: en.disabled, hint: en.reasons["code-invalid"], offers: fields });
    assert.deepEqual(instance.stored(), []);

    await tablet.page.fill("#code", CODE);
    await tablet.page.click("#enable");
    await eventually(tablet.view, { status: en.enabled, hint: "", offers: ["name-label", "test", "disable"] });
    assert.deepEqual(
      instance.stored().map(({ name, endpoint }) => ({ name, endpoint })),
      [{ name: "Hall tablet", endpoint: tablet.subscriptions[0].endpoint }],
    );
  });

  await t.test("on the next visit it is still subscribed, and can change its name", async () => {
    await tablet.visit();
    // The page is about the messages now; the settings are one tap away.
    assert.deepEqual(await tablet.view(), { status: en.enabled, hint: "", offers: [] });
    await eventually(() => tablet.page.innerText("#messages"), en.noMessages);
    await tablet.openSettings();
    assert.deepEqual(await tablet.view(), { status: en.enabled, hint: "", offers: ["name-label", "test", "disable"] });
    assert.equal(await tablet.page.inputValue("#name"), "Hall tablet");

    await tablet.page.fill("#name", "Kitchen tablet");
    await tablet.page.click("#save-name");
    await eventually(tablet.view, { status: en.enabled, hint: en.nameSaved, offers: ["name-label", "test", "disable"] });
    assert.deepEqual(instance.stored().map(({ name }) => name), ["Kitchen tablet"]);
  });

  await t.test("a test notification arrives, and the service worker shows it", async () => {
    await tablet.page.click("#test");
    await eventually(async () => (await tablet.view()).hint, en.testSent);
    const [message] = tablet.subscriptions[0].received();
    assert.equal(message.notification.title, APP_TITLE);
    // The page is open, so there is nothing unread.
    assert.equal(message.app_badge, undefined);
    assert.match(message.notification.body, new RegExp(`^${en.testBody} \\(\\d{2}:\\d{2}:\\d{2}\\)$`));

    await deliverPushMessage(tablet.page, message);
    await eventually(() => tablet.notifications(APP_TITLE), [message.notification.body]);
    // The list has it as well, also where the browser would show nothing.
    await eventually(tablet.messages, [[en.newMessages, [APP_TITLE]]]);
  });

  await t.test("a notification of a flow leads to the list, and brings the number of unread messages", async () => {
    const answer = await instance.request({
      method: "POST",
      path: "/test-flow/send",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ devices: ["Kitchen tablet"] }),
    });
    assert.equal(answer.json().sent, 1);
    const message = tablet.subscriptions[0].received().at(-1);
    assert.equal(message.notification.navigate, `${origin}/push/`);
    assert.equal(message.app_badge, "1");

    await deliverPushMessage(tablet.page, message);
    await eventually(() => tablet.notifications("Node-RED"), ["Sent by the test flow"]);
  });

  await t.test("the page lists what was sent, marks what is new, and a tap on it opens the click URL", async () => {
    await tablet.visit();
    await eventually(tablet.messages, [[en.newMessages, ["Node-RED"]], [en.today, [APP_TITLE]]]);
    assert.equal(await tablet.page.innerText(".message.new .message-body"), "Sent by the test flow");
    assert.equal(await tablet.page.evaluate(() => window.clearedBadges), 1);
    await tablet.page.click(".message.new a");
    await tablet.page.waitForURL(`${origin}/dashboard`);

    await tablet.visit();
    await eventually(tablet.messages, [[en.today, ["Node-RED", APP_TITLE]]]);
    // Another device sees nothing of it, and only its secret opens the list.
    const { endpoint } = tablet.subscriptions[0];
    const answer = await instance.request({
      method: "POST",
      path: "/push/messages",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint, auth: tablet.subscriptions[1].keys.auth }),
    });
    assert.deepEqual(answer.json(), { ok: true, messages: [], badge: 0 });
  });

  await t.test("a message is deleted with two taps on the same place, and nothing of the page moves", async () => {
    const first = tablet.page.locator(".message", { hasText: "Sent by the test flow" });
    const button = first.locator("button");
    const [card, cross] = [await first.boundingBox(), await button.boundingBox()];
    // Large enough for a finger, inside the message and beside its text.
    assert.ok(cross.width >= 44 && cross.height >= 44, JSON.stringify(cross));
    assert.ok(cross.x >= card.x && cross.x + cross.width <= card.x + card.width + 0.5);
    const time = await first.locator("time").boundingBox();
    assert.ok(time.x + time.width <= cross.x + 0.5, "the time and the button do not overlap");
    assert.equal(await button.getAttribute("aria-label"), en.deleteMessage);

    const [x, y] = [cross.x + cross.width / 2, cross.y + cross.height / 2];
    await tablet.page.mouse.click(x, y);
    assert.equal(await button.innerText(), en.deleteNow);
    assert.deepEqual(await first.boundingBox(), card);
    // A tap elsewhere is a "no".
    await tablet.page.click("h1");
    assert.equal(await button.getAttribute("aria-label"), en.deleteMessage);

    // The message slides aside for a moment before the button lies open there.
    await tablet.page.mouse.click(x, y);
    await eventually(() => tablet.page.evaluate((at) => document.elementFromPoint(...at).className, [x, y]), "delete asking");
    await tablet.page.mouse.click(x, y);
    await eventually(tablet.messages, [[en.today, [APP_TITLE]]]);
    assert.equal(new URL(tablet.page.url()).pathname, "/push/");
    await tablet.visit();
    await eventually(tablet.messages, [[en.today, [APP_TITLE]]]);
  });

  await t.test("an open page shows a message that arrives in the meantime", async () => {
    // Fifteen seconds of the page pass at once.
    const watcher = await newDevice({ locale: "en-US" });
    await watcher.page.clock.install();
    await watcher.visit();
    await watcher.page.fill("#name", "Watcher");
    await watcher.page.fill("#code", CODE);
    await watcher.page.click("#enable");
    await eventually(() => watcher.page.innerText("#messages"), en.noMessages);
    const answer = await instance.request({
      method: "POST",
      path: "/test-flow/send",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ devices: ["Watcher"] }),
    });
    assert.equal(answer.json().sent, 1);
    assert.deepEqual(await watcher.messages(), []);
    await watcher.page.clock.runFor(15_000);
    await eventually(watcher.messages, [[en.newMessages, ["Node-RED"]]]);
    assert.deepEqual(watcher.problems, []);

    await watcher.page.click("#disable");
    await eventually(() => instance.stored().map(({ name }) => name), ["Kitchen tablet"]);
    assert.equal(await watcher.page.isVisible("#messages"), false);
  });

  await t.test("on a phone a swipe to the left deletes a message", async () => {
    const phone = await newDevice({ locale: "en-US", viewport: { width: 390, height: 480 }, isMobile: true, hasTouch: true });
    await phone.visit();
    await phone.page.fill("#name", "Phone");
    await phone.page.fill("#code", CODE);
    await phone.page.tap("#enable");
    await eventually(() => phone.page.innerText("#messages"), en.noMessages);
    for (let sent = 0; sent < 8; sent += 1) {
      const answer = await instance.request({
        method: "POST",
        path: "/test-flow/send",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ devices: ["Phone"] }),
      });
      assert.equal(answer.json().sent, 1);
    }
    // The page is open, but asks for its list only every fifteen seconds.
    assert.equal(phone.subscriptions[0].received().at(-1).app_badge, "8");
    await phone.visit();
    const count = () => phone.page.locator(".message").count();
    await eventually(count, 8);

    // Real touches: the browser decides itself what is a swipe, a tap or scrolling.
    const session = await phone.context.newCDPSession(phone.page);
    const finger = async (item, dx, dy) => {
      const box = await item.boundingBox();
      const [x, y] = [box.x + box.width * 0.8, box.y + box.height / 2];
      const touch = (type, touchPoints) => session.send("Input.dispatchTouchEvent", { type, touchPoints });
      await touch("touchStart", [{ x, y }]);
      for (let step = 1; step <= 10; step += 1) {
        await touch("touchMove", [{ x: x + (dx * step) / 10, y: y + (dy * step) / 10 }]);
      }
      await touch("touchEnd", []);
    };
    const message = phone.page.locator(".message").nth(1);
    const button = message.locator("button");
    const label = () => button.getAttribute("aria-label");
    // How far the message has slid to the left.
    const slid = () => message.evaluate((item) => Math.round(item.firstElementChild.getBoundingClientRect().left - item.getBoundingClientRect().left - item.clientLeft));

    // The button of a computer takes no room here, but a screen reader finds it.
    assert.ok((await button.boundingBox()).width <= 1);
    assert.equal(await label(), en.deleteMessage);

    await finger(message, -20, -150);
    await eventually(() => phone.page.evaluate(() => window.scrollY > 50), true);
    assert.deepEqual([await slid(), await label()], [0, en.deleteMessage]);

    // A new visit, because the page goes on scrolling for a while.
    await phone.visit();
    await eventually(count, 8);
    const before = await message.boundingBox();
    await finger(message, -90, 5);
    await eventually(slid, -96);
    assert.equal(await label(), en.deleteNow);
    assert.deepEqual(await message.boundingBox(), before);
    // A tap on the message closes it and does not open its link.
    await phone.page.touchscreen.tap(before.x + 60, before.y + before.height / 2);
    await eventually(slid, 0);
    assert.equal(await label(), en.deleteMessage);

    await finger(message, -90, 5);
    await eventually(slid, -96);
    await phone.page.touchscreen.tap(before.x + before.width - 40, before.y + before.height / 2);
    await eventually(count, 7);
    await finger(message, -280, 5);
    await eventually(count, 6);
    assert.equal(new URL(phone.page.url()).pathname, "/push/");
    await phone.visit();
    await eventually(count, 6);

    await phone.page.touchscreen.tap(before.x + 60, before.y + before.height / 2);
    await phone.page.waitForURL(`${origin}/dashboard`);
    await phone.visit();
    await phone.page.tap("#settings-title");
    await phone.page.tap("#disable");
    await eventually(() => instance.stored().map(({ name }) => name), ["Kitchen tablet"]);
    assert.deepEqual(phone.problems, []);
  });

  await t.test("in the app on the home screen, the page of a message opens below a line that leads back", async () => {
    const phone = await newDevice({ locale: "en-US", viewport: { width: 390, height: 480 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
    // The way an iPhone tells that the page was opened from the home screen.
    await phone.context.addInitScript(() => { Object.defineProperty(Navigator.prototype, "standalone", { value: true }); });
    await phone.visit();
    await phone.page.fill("#name", "Phone");
    await phone.page.fill("#code", CODE);
    await phone.page.tap("#enable");
    await eventually(() => phone.page.innerText("#messages"), en.noMessages);
    const send = async (heading, url) => {
      const answer = await instance.request({
        method: "POST",
        path: "/test-flow/send-sourced",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ devices: ["Phone"], heading, url }),
      });
      assert.equal(answer.json().sent, 1);
    };
    await send("Login", "/login");
    await send("Closed", "/closed");
    await send("Dashboard", "/dashboard");
    await phone.visit();
    const list = [[en.newMessages, ["Dashboard", "Closed", "Login"]]];
    await eventually(phone.messages, list);

    const open = (title) => phone.page.locator(".message", { hasText: title }).locator("a").tap();
    const frame = phone.page.frameLocator("#viewer iframe");
    const isListShown = () => phone.page.evaluate(() => document.getElementById("viewer").hidden
      && document.querySelector("#viewer iframe") === null && document.getElementById("message-list").checkVisibility({ visibilityProperty: true }));
    const steps = () => phone.page.evaluate(() => history.length);
    const before = await steps();

    await open("Dashboard");
    await eventually(() => frame.locator("a").allInnerTexts(), ["Dark", "Elsewhere"]);
    assert.equal(await isListShown(), false);
    assert.equal(await phone.page.evaluate(() => document.getElementById("message-list").checkVisibility({ visibilityProperty: true })), false);
    // The page has all the room below the line, and the address stays the one of the app.
    const [bar, rest] = [await phone.page.locator(".viewer-bar").boundingBox(), await phone.page.locator("#viewer iframe").boundingBox()];
    assert.deepEqual([bar.x, bar.y, bar.width], [0, 0, 390]);
    assert.deepEqual([rest.x, rest.y, rest.width, rest.height], [0, bar.height, 390, 480 - bar.height]);
    assert.ok(bar.height >= 44 && bar.height < 50, `${bar.height}`);
    assert.equal(phone.page.url(), `${origin}/push/`);
    const paper = () => phone.page.evaluate(() => getComputedStyle(document.querySelector("#viewer iframe")).backgroundColor);
    assert.equal(await paper(), "rgb(255, 255, 255)");

    // What arrives now is not seen, so it counts at the icon.
    await send("Later", "/dashboard");
    assert.equal(phone.subscriptions[0].received().at(-1).app_badge, "1");
    const back = phone.page.locator("#viewer-back");
    assert.equal(await back.innerText(), `\u2039 ${en.back}`);
    // The element that has the focus, and whether a ring shows it.
    const focus = () => phone.page.evaluate(() => {
      const element = document.activeElement;
      return [element.id || element.className, getComputedStyle(element).outlineStyle !== "none"];
    });
    assert.deepEqual(await focus(), ["viewer-back", false]);
    await back.tap();
    assert.equal(await isListShown(), true);
    await eventually(phone.messages, [[en.newMessages, ["Later", ...list[0][1]]]]);

    // The back key of the device does the same, and first goes back in the page itself.
    await open("Dashboard");
    await frame.locator("a", { hasText: "Dark" }).tap();
    await eventually(() => frame.locator("body").innerText(), "Dark");
    await eventually(paper, "rgba(0, 0, 0, 0)");
    assert.equal(await steps(), before + 2);
    await phone.page.evaluate(() => history.back());
    await eventually(() => frame.locator("a").count(), 2);
    assert.equal(await isListShown(), false);
    await phone.page.evaluate(() => history.back());
    await eventually(isListShown, true);
    assert.deepEqual(await focus(), ["message-content", false]);

    // The line leads to the list at once, wherever the page has gone.
    await open("Dashboard");
    await frame.locator("a", { hasText: "Dark" }).tap();
    await eventually(() => frame.locator("body").innerText(), "Dark");
    await back.tap();
    assert.equal(await isListShown(), true);

    // A tap on a notification leads to the list as well.
    await open("Dashboard");
    await deliverPushMessage(phone.page, phone.subscriptions[0].received().at(-1));
    await eventually(() => phone.notifications("Later"), ["Sent by the test flow"]);
    assert.equal(await isListShown(), false);
    const [worker] = phone.context.serviceWorkers();
    await worker.evaluate(async () => {
      const [notification] = await self.registration.getNotifications();
      self.dispatchEvent(new NotificationEvent("notificationclick", { notification }));
    });
    await eventually(isListShown, true);
    assert.deepEqual(await phone.notifications("Later"), []);

    // Unless the send node says that a tap opens the click URL itself.
    const direct = await instance.request({
      method: "POST",
      path: "/test-flow/send-direct",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ devices: ["Phone"], title: "Direct" }),
    });
    assert.equal(direct.json().sent, 1);
    await deliverPushMessage(phone.page, phone.subscriptions[0].received().at(-1));
    await eventually(async () => (await phone.notifications("Direct")).length, 1);
    // A browser opens a window only after a real tap, so the call is noted instead.
    const windows = await worker.evaluate(async () => {
      const opened = [];
      Object.defineProperty(self.clients, "openWindow", { configurable: true, value: async (url) => { opened.push(url); } });
      const [notification] = await self.registration.getNotifications();
      const event = new NotificationEvent("notificationclick", { notification });
      self.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 200));
      delete self.clients.openWindow;
      return opened;
    });
    assert.deepEqual(windows, [`${origin}/dashboard`]);
    // The message is in the list all the same.
    await phone.visit();
    await eventually(async () => (await phone.messages())[0], [en.newMessages, ["Direct"]]);

    // With a keyboard, the ring shows the way there and back.
    await phone.page.keyboard.press("Tab");
    await phone.page.locator(".message", { hasText: "Dashboard" }).locator("a").focus();
    await phone.page.keyboard.press("Enter");
    await eventually(focus, ["viewer-back", true]);
    await phone.page.keyboard.press("Enter");
    await eventually(isListShown, true);
    assert.deepEqual(await focus(), ["message-content", true]);

    // Outside of the app: what the frame shows, a link to another server, a
    // page that does not let itself be framed, and a login on another server.
    const elsewhere = `http://localhost:${instance.port}/elsewhere`;
    await open("Dashboard");
    await frame.locator("a", { hasText: "Dark" }).tap();
    await eventually(() => frame.locator("body").innerText(), "Dark");
    await phone.page.tap("#viewer-browser");
    await phone.page.waitForURL(`${origin}/dark`);
    await phone.visit();
    await open("Dashboard");
    await frame.locator("a", { hasText: "Elsewhere" }).tap();
    await phone.page.waitForURL(elsewhere);
    await phone.visit();
    assert.deepEqual(phone.problems, []);
    await open("Closed");
    await phone.page.waitForURL(`${origin}/closed`);
    await phone.visit();
    await open("Login");
    await phone.page.waitForURL(elsewhere);
    // The browser may still say what it refused before the page is gone. Nothing else went wrong.
    assert.deepEqual(phone.problems.filter((problem) => !/X-Frame-Options|Content Security Policy/.test(problem)), []);

    await phone.visit();
    await phone.page.tap("#settings-title");
    await phone.page.tap("#disable");
    await eventually(() => instance.stored().map(({ name }) => name), ["Kitchen tablet"]);
  });

  await t.test("a device that unsubscribes while the server is away is removed on its next visit", async () => {
    const away = (route) => route.abort("connectionrefused");
    await tablet.page.route("**/push/unsubscribe", away);
    await tablet.openSettings();
    await tablet.page.click("#disable");
    const fields = ["name-label", "code-label", "enable"];
    await eventually(tablet.view, { status: en.disabled, hint: en.notTold, offers: fields });
    assert.equal(instance.stored().length, 1);

    await tablet.page.unroute("**/push/unsubscribe", away);
    await tablet.visit();
    assert.deepEqual(await tablet.view(), { status: en.disabled, hint: "", offers: fields });
    assert.deepEqual(instance.stored(), []);
  });

  await t.test("a German browser in dark colours gets a German page in dark colours", async () => {
    const phone = await newDevice({ locale: "de-DE", colorScheme: "dark" });
    await phone.visit();
    assert.equal((await phone.view()).status, de.disabled);
    const page = await phone.page.evaluate(() => {
      const brightness = (colour) => colour.match(/\d+/g).slice(0, 3).reduce((sum, part) => sum + Number(part), 0);
      const { backgroundColor, color } = getComputedStyle(document.body);
      return { language: document.documentElement.lang, dark: brightness(backgroundColor) < 150, lightText: brightness(color) > 600 };
    });
    assert.deepEqual(page, { language: "de", dark: true, lightText: true });

    // With the server at hand, unsubscribing needs no second visit.
    await phone.page.fill("#name", "Handy Anna");
    await phone.page.fill("#code", CODE);
    await phone.page.click("#enable");
    await eventually(async () => (await phone.view()).status, de.enabled);
    assert.equal(instance.stored().length, 1);
    await phone.page.click("#disable");
    await eventually(phone.view, { status: de.disabled, hint: "", offers: ["name-label", "code-label", "enable"] });
    // The page shows this as soon as the browser has given the subscription up, and tells the server after that.
    await eventually(() => instance.stored(), []);
    assert.deepEqual(phone.problems, []);
  });

  await t.test("an Android device is offered its model as the name, and a device without a name is asked for one", async () => {
    const phone = await newDevice({ locale: "de-DE" });
    // What Chrome says on an Android phone. The user agent no longer names the model.
    const session = await phone.context.newCDPSession(phone.page);
    await session.send("Emulation.setUserAgentOverride", {
      userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
      acceptLanguage: "de-DE",
      userAgentMetadata: { platform: "Android", platformVersion: "16.0.0", architecture: "", model: "Pixel 7", mobile: true },
    });
    await phone.visit();
    assert.equal(await phone.page.inputValue("#name"), "Pixel 7");
    await phone.page.fill("#code", CODE);
    await phone.page.click("#enable");
    await eventually(phone.view, { status: de.enabled, hint: "", offers: ["name-label", "test", "disable"] });
    assert.deepEqual(instance.stored().map(({ name }) => name), ["Pixel 7"]);

    // As for a device that subscribed before a name was needed.
    const answer = await instance.request({
      method: "POST",
      path: "/push/rename",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: phone.subscriptions[0].endpoint, name: "" }),
    });
    assert.deepEqual(answer.json(), { ok: true });
    await phone.visit();
    assert.deepEqual(await phone.view(), { status: de.enabled, hint: de.nameMissing, offers: ["name-label", "save-name", "test", "disable"] });
    await phone.page.click("#save-name");
    await eventually(async () => (await phone.view()).hint, de.nameSaved);
    assert.deepEqual(instance.stored().map(({ name }) => name), ["Pixel 7"]);
    assert.deepEqual(phone.problems, []);
  });

  await t.test("Chromium finds no mistake in the manifest, and the page breaks no rule of its security policy", async () => {
    const session = await tablet.context.newCDPSession(tablet.page);
    const manifest = await session.send("Page.getAppManifest");
    assert.equal(manifest.url, `${origin}/push/manifest.webmanifest`);
    assert.deepEqual(manifest.errors, []);
    assert.equal(JSON.parse(manifest.data).name, APP_TITLE);
    assert.deepEqual(tablet.problems, []);
  });
});
