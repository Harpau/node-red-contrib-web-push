"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  mergeSendOptions,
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

  // Data that cannot be written as JSON, without repeating a foreign error text.
  const cyclic = { id: 1 };
  cyclic.self = cyclic;
  const failing = { toJSON() { throw new Error("text of a foreign error"); } };
  for (const data of [cyclic, { count: 10n }, failing]) {
    assert.throws(() => buildNotification({ title: "x", data }), (error) => {
      assert.ok(error instanceof NotificationError);
      assert.equal(error.message, "notification data must be a JSON value");
      return true;
    });
  }
  assert.deepEqual(buildNotification({ title: "x", data: null }), { title: "x", data: null });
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

test("the badge count is sent inside the notification and next to it", () => {
  // Safari 18.4 to 18.6 read "app_badge" inside "notification", Safari 26 next to it.
  const withBadge = buildNotification({ title: "T", badge: 3 });
  assert.deepEqual(JSON.parse(serializeForSubscription(withBadge, { appUrl: "https://nodered.example/web-push/" })), {
    web_push: 8030,
    notification: { title: "T", app_badge: "3", navigate: "https://nodered.example/web-push/" },
    app_badge: "3",
  });
  // Without a click URL the service worker shows the message and sets the badge.
  assert.deepEqual(JSON.parse(serializeForSubscription(withBadge, {})), {
    notification: { title: "T", app_badge: "3" },
    app_badge: "3",
  });
  // Zero clears the badge, so it has to be sent as well.
  assert.deepEqual(JSON.parse(serializeForSubscription(buildNotification({ title: "T", badge: "0" }), {})), {
    notification: { title: "T", app_badge: "0" },
    app_badge: "0",
  });
  assert.equal(withBadge.navigate, undefined, "the shared notification object stays unchanged");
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

test("msg.pushOptions takes the place of the node settings, value by value", () => {
  const settings = { ttl: "86400", urgency: "normal", topic: "door" };
  const options = (overrides) => buildSendOptions(mergeSendOptions(settings, overrides));

  for (const none of [undefined, null, {}, { ttl: undefined, urgency: null, topic: undefined }]) {
    assert.deepEqual(options(none), { TTL: 86400, urgency: "normal", topic: "door" });
  }
  assert.deepEqual(options({ ttl: 300 }), { TTL: 300, urgency: "normal", topic: "door" });
  assert.deepEqual(options({ ttl: " 60 " }), { TTL: 60, urgency: "normal", topic: "door" });
  assert.deepEqual(options({ ttl: 0, urgency: "high", topic: "alarm" }), { TTL: 0, urgency: "high", topic: "alarm" });
  // An empty topic sends this message without one.
  assert.deepEqual(options({ topic: "" }), { TTL: 86400, urgency: "normal" });
  assert.deepEqual(settings, { ttl: "86400", urgency: "normal", topic: "door" }, "the node settings stay as they are");

  const refused = [
    [{ ttl: -1 }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ ttl: 1.5 }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ ttl: true }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ ttl: "" }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ ttl: "1e3" }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ ttl: 2419201 }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ ttl: [5] }, "TTL must be a whole number of seconds between 0 and 2419200"],
    [{ urgency: "urgent" }, "urgency must be very-low, low, normal or high"],
    [{ urgency: 5 }, "msg.pushOptions.urgency must be a string"],
    [{ topic: "has space" }, "topic must be 1 to 32 characters from A-Z, a-z, 0-9, - and _"],
    [{ topic: 5 }, "msg.pushOptions.topic must be a string"],
    // A misspelled key would otherwise be ignored without a word.
    [{ urgancy: "high" }, "msg.pushOptions has an unknown key: urgancy"],
    [{ TTL: 5 }, "msg.pushOptions has an unknown key: TTL"],
    ["high", "msg.pushOptions must be an object"],
    [5, "msg.pushOptions must be an object"],
    [[{ ttl: 5 }], "msg.pushOptions must be an object"],
  ];
  for (const [overrides, message] of refused) {
    assert.throws(() => options(overrides), (error) => {
      assert.ok(error instanceof NotificationError, JSON.stringify(overrides));
      assert.equal(error.message, message);
      return true;
    });
  }
});
