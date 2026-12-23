"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { buildNotification, serializeForSubscription } = require("../lib/notification");
const { startServiceWorker } = require("./helpers/fake-service-worker");
const { createSubscription, createVapidKeys } = require("./helpers/fixtures");

const SCOPE = "https://nodered.example/push/";

function start(options = {}) {
  return startServiceWorker({ publicKey: createVapidKeys().publicKey, scope: SCOPE, ...options });
}

/** The message the send node produces for a payload, as the service worker receives it. */
function messageFor(payload, subscription = {}) {
  return serializeForSubscription(buildNotification(payload, { title: "Home" }), subscription);
}

test("takes over at once and shows the notification of a push message", async () => {
  const worker = start();
  await worker.dispatch("install");
  await worker.dispatch("activate");
  assert.equal(worker.state.skippedWaiting, 1);
  assert.equal(worker.state.claimed, 1);

  await worker.push(messageFor(
    { title: "Alarm", body: "Smoke", url: "https://nodered.example/ui", tag: "alarm", silent: true, data: { id: 7 } },
  ));
  assert.deepEqual(worker.state.shown, [{
    title: "Alarm",
    options: {
      body: "Smoke",
      tag: "alarm",
      silent: true,
      data: { navigate: "https://nodered.example/ui", data: { id: 7 } },
    },
  }]);
  assert.deepEqual(worker.state.badge, []);
});

test("messages without usable content still show a notification", async () => {
  const worker = start();
  await worker.push();
  await worker.push("plain text, no JSON");
  await worker.push("42");
  await worker.push({ unrelated: true });
  assert.deepEqual(worker.state.shown.map((entry) => entry.title), [SCOPE, "plain text, no JSON", SCOPE, SCOPE]);
});

test("sets the badge from the count next to the notification or inside it", async () => {
  // What the send node sends: the count in both places.
  const both = start();
  await both.push(messageFor({ body: "Mail", badge: 3 }));
  assert.deepEqual(both.state.badge, [["set", 3]]);
  assert.equal(both.state.shown.length, 1);

  // Only next to the notification, as Safari 26 reads it.
  const outside = start();
  await outside.push({ notification: { title: "T" }, app_badge: "4" });
  assert.deepEqual(outside.state.badge, [["set", 4]]);

  // Only inside: a message of package version 0.2.0 that a push service still held.
  const inside = start();
  await inside.push({ web_push: 8030, notification: { title: "T", navigate: SCOPE, app_badge: "2" } });
  assert.deepEqual(inside.state.badge, [["set", 2]]);

  // The count next to the notification wins, also as a number.
  const different = start();
  await different.push({ notification: { title: "T", app_badge: "2" }, app_badge: 5 });
  assert.deepEqual(different.state.badge, [["set", 5]]);
});

test("a count of zero clears the badge, and no count leaves it alone", async () => {
  const worker = start();
  await worker.push(messageFor({ body: "Read", badge: 0 }));
  assert.deepEqual(worker.state.badge, [["clear"]]);

  await worker.push(messageFor("No badge in this one"));
  assert.deepEqual(worker.state.badge, [["clear"]]);
  assert.equal(worker.state.shown.length, 2);
});

test("a browser without badges, or a failing badge call, still shows the notification", async () => {
  const withoutApi = start({ badgeApi: false });
  await withoutApi.push(messageFor({ body: "Mail", badge: 3 }));
  assert.equal(withoutApi.state.shown.length, 1);
  assert.deepEqual(withoutApi.state.badge, []);

  const failing = start({ failBadge: true });
  await failing.push(messageFor({ body: "Mail", badge: 3 }));
  assert.equal(failing.state.shown.length, 1);
  assert.deepEqual(failing.state.badge, [["set", 3]]);
});

test("a tap focuses the open window of the target or opens it", async () => {
  const target = "https://nodered.example/ui";
  const click = (data) => {
    const notification = { data, closed: 0, close() { this.closed += 1; } };
    return { notification };
  };

  let focused = 0;
  const told = [];
  const open = start({ windows: [
    { url: "https://nodered.example/other", focus() {}, postMessage() { told.push("other"); } },
    { url: target, focus() { focused += 1; }, postMessage(data) { told.push(data); } },
  ] });
  const event = click({ navigate: target });
  await open.dispatch("notificationclick", event);
  assert.equal(event.notification.closed, 1);
  assert.equal(focused, 1);
  // The page may show the page of a message instead of its list.
  assert.deepEqual(told, ["show-messages"]);
  assert.deepEqual(open.state.opened, []);

  const closed = start();
  await closed.dispatch("notificationclick", click({ navigate: target }));
  await closed.dispatch("notificationclick", click({}));
  await closed.dispatch("notificationclick", click(undefined));
  assert.deepEqual(closed.state.opened, [target, SCOPE, SCOPE]);
});

test("a tap completes a click target that is only a path", async () => {
  // What the send node sends to a subscription that names no page of its own.
  const message = messageFor({ body: "Smoke", url: "/dashboard?room=2" });
  assert.equal(JSON.parse(message).web_push, undefined, "without a full address no browser may open it on its own");

  let focused = 0;
  const target = "https://nodered.example/dashboard?room=2";
  const worker = start({ windows: [{ url: target, focus() { focused += 1; }, postMessage() {} }] });
  const other = start();
  for (const each of [worker, other]) {
    await each.push(message);
    await each.dispatch("notificationclick", { notification: { data: each.state.shown[0].options.data, close() {} } });
  }
  assert.equal(focused, 1);
  assert.deepEqual(worker.state.opened, []);
  assert.deepEqual(other.state.opened, [target]);
});

test("a renewed subscription replaces the old one on the server", async () => {
  const old = createSubscription();
  const next = createSubscription();
  const asBrowserObject = ({ endpoint, keys }) => ({ endpoint, toJSON: () => ({ endpoint, expirationTime: null, keys }) });

  // The browser hands over the new subscription.
  const worker = start();
  await worker.dispatch("pushsubscriptionchange", { oldSubscription: asBrowserObject(old), newSubscription: asBrowserObject(next) });
  assert.deepEqual(worker.state.fetches, [{
    url: `${SCOPE}subscribe`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    // No name: the server keeps the one of the entry that is replaced.
    body: { subscription: { endpoint: next.endpoint, expirationTime: null, keys: next.keys }, replaces: old.endpoint, appUrl: SCOPE },
  }]);
  assert.deepEqual(worker.state.subscribeCalls, []);

  // The browser only reports the loss: the script subscribes again with the server's key.
  const keys = createVapidKeys();
  const resubscribing = start({ publicKey: keys.publicKey, renewed: asBrowserObject(next) });
  await resubscribing.dispatch("pushsubscriptionchange", { oldSubscription: asBrowserObject(old), newSubscription: null });
  assert.equal(resubscribing.state.subscribeCalls.length, 1);
  assert.equal(resubscribing.state.subscribeCalls[0].userVisibleOnly, true);
  assert.equal(resubscribing.state.subscribeCalls[0].applicationServerKey.toString("base64url"), keys.publicKey);
  assert.equal(resubscribing.state.fetches[0].body.replaces, old.endpoint);
  assert.equal(resubscribing.state.fetches[0].body.subscription.endpoint, next.endpoint);
});
