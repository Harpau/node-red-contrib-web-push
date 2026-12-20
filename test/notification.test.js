"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  serializeForSubscription,
} = require("../lib/notification");

test("a string payload becomes the body with the default title", () => {
  assert.deepEqual(buildNotification("Door open", { title: "Home" }), { title: "Home", body: "Door open" });
});

test("an object payload overrides node defaults", () => {
  const notification = buildNotification(
    { title: "Alarm", body: "Smoke", url: "https://nodered.example/ui", badge: 3, silent: 0, data: { id: 1 } },
    { title: "Home", url: "https://nodered.example/", tag: "home" },
  );
  assert.deepEqual(notification, {
    title: "Alarm",
    body: "Smoke",
    navigate: "https://nodered.example/ui",
    tag: "home",
    silent: false,
    app_badge: "3",
    data: { id: 1 },
  });
});

test("invalid payloads fail with a clear message", () => {
  assert.throws(() => buildNotification(undefined, { title: "x" }), NotificationError);
  assert.throws(() => buildNotification(["a"], { title: "x" }), /string or an object/);
  assert.throws(() => buildNotification("x", {}), /title is missing/);
  assert.throws(() => buildNotification({ title: "x", url: "/relative" }), /absolute URL/);
  assert.throws(() => buildNotification({ title: "x", url: "file:///etc/passwd" }), /http or https/);
  assert.throws(() => buildNotification({ title: "x", badge: -1 }), /badge/);
  assert.throws(() => buildNotification({ title: "x", dir: "up" }), /dir/);
  assert.throws(() => buildNotification({ title: { a: 1 } }), /title must be a string/);
});

test("serializes declarative web push only when a click URL exists", () => {
  const notification = buildNotification("Body", { title: "T" });
  assert.deepEqual(JSON.parse(serializeForSubscription(notification, {})), { notification: { title: "T", body: "Body" } });
  assert.deepEqual(
    JSON.parse(serializeForSubscription(notification, { appUrl: "https://nodered.example/web-push/" })),
    { web_push: 8030, notification: { title: "T", body: "Body", navigate: "https://nodered.example/web-push/" } },
  );
  assert.equal(notification.navigate, undefined, "the shared notification object stays unchanged");
});

test("rejects payloads above the size limit", () => {
  const notification = buildNotification("x".repeat(4000), { title: "T" });
  assert.throws(() => serializeForSubscription(notification), /larger than/);
});

test("builds send options", () => {
  assert.deepEqual(buildSendOptions({ ttl: "60", urgency: "high", topic: "door" }), { TTL: 60, urgency: "high", topic: "door" });
  assert.deepEqual(buildSendOptions({ ttl: "", urgency: "", topic: "" }), {});
  assert.throws(() => buildSendOptions({ ttl: -1 }), /TTL/);
  assert.throws(() => buildSendOptions({ urgency: "urgent" }), /urgency/);
  assert.throws(() => buildSendOptions({ topic: "has space" }), /topic/);
});
