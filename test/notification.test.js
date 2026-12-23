"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  chooseTapTarget,
  mergeSendOptions,
  parseClickTarget,
  serializeForSubscription,
} = require("../lib/notification");

test("a string payload becomes the body with the default title", () => {
  assert.deepEqual(buildNotification("Door open", { title: "Home" }), { title: "Home", body: "Door open" });
});

test("a number or a truth value becomes the body as text", () => {
  assert.equal(buildNotification(21.5, { title: "Home" }).body, "21.5");
  assert.equal(buildNotification(0, { title: "Home" }).body, "0");
  assert.equal(buildNotification(true, { title: "Home" }).body, "true");
  assert.equal(buildNotification(false, { title: "Home" }).body, "false");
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
  assert.throws(() => buildNotification({ title: "x", url: "relative" }), /^NotificationError: notification url must be an absolute URL or a path such as \/dashboard$/);
  assert.throws(() => buildNotification({ title: "x", url: "file:///etc/passwd" }), /notification url must use http or https/);
  assert.throws(() => buildNotification({ title: "x", icon: "/icon.png" }), /notification icon must be an absolute URL$/);
  assert.throws(() => buildNotification({ title: "x", image: "image.png" }), /notification image must be an absolute URL$/);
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

test("a click target is an address or a path on the server of the device", () => {
  const appUrl = "https://nodered.example/red/web-push/";
  const completed = (url) => {
    const { navigate } = JSON.parse(serializeForSubscription({ title: "T", navigate: parseClickTarget(url, "click URL") }, { appUrl })).notification;
    return navigate;
  };
  assert.equal(completed("/dashboard"), "https://nodered.example/dashboard");
  assert.equal(completed(" /ui/#/1?x=2 "), "https://nodered.example/ui/#/1?x=2");
  assert.equal(completed("/"), "https://nodered.example/");
  assert.equal(completed("https://wiki.example/a b"), "https://wiki.example/a%20b");
  for (const unset of [undefined, null, "", "   "]) {
    assert.equal(parseClickTarget(unset, "click URL"), undefined);
    assert.equal(completed(unset), appUrl);
  }

  // What looks like a path but names another server, in the ways a URL parser reads it.
  // The last two name the server that the check itself uses as a stand-in.
  for (const url of [
    "//other.example/x", "/\\other.example", "/\t/other.example", "/\n\\other.example", "\\\\other.example", "//", "/\t/[",
    "//device.invalid/x", "/\\device.invalid/x",
  ]) {
    assert.throws(() => parseClickTarget(url, "click URL"), /^NotificationError: click URL must be an absolute URL or a path such as \/dashboard$/, JSON.stringify(url));
  }
  assert.equal(completed("/.//other.example"), "https://nodered.example//other.example");
  assert.throws(() => parseClickTarget("dashboard", "click URL"), /click URL must be an absolute URL or a path/);
  assert.throws(() => parseClickTarget("javascript:alert(1)", "click URL"), /click URL must use http or https/);

  // Without the address of a page, the path is left to the service worker.
  const alone = JSON.parse(serializeForSubscription(buildNotification({ title: "T", url: "/dashboard" }), {}));
  assert.deepEqual(alone, { notification: { title: "T", navigate: "/dashboard" } });
});

test("where the device has a list, a tap opens the page with that list", () => {
  const url = "https://nodered.example/web-push/";
  // Whatever the message or the subscription names, and also where the subscription names no page.
  for (const target of [undefined, "/dashboard", "https://status.example/"]) {
    for (const subscription of [{}, { appUrl: "https://nodered.example/other/" }]) {
      const notification = buildNotification({ title: "T", url: target });
      const { navigate } = notification;
      assert.deepEqual(
        JSON.parse(serializeForSubscription(notification, subscription, { url })),
        { web_push: 8030, notification: { title: "T", navigate: url } },
      );
      assert.equal(notification.navigate, navigate, "the shared notification object stays unchanged");
    }
  }
  // A list whose page is not known leaves the click target as it is.
  const { notification } = JSON.parse(serializeForSubscription(buildNotification({ title: "T", url: "/dashboard" }), { appUrl: url }, { url: undefined, badge: 1 }));
  assert.equal(notification.navigate, "https://nodered.example/dashboard");
});

test("a tap opens the click target at once where the message says so", () => {
  const url = "https://nodered.example/web-push/";
  const opened = (target, subscription, tapOpens) => {
    const text = serializeForSubscription(buildNotification({ title: "T", url: target }), subscription, { url, badge: 2, tapOpens });
    const { web_push: magic, app_badge: badge, notification } = JSON.parse(text);
    assert.deepEqual([magic, badge], [8030, "2"], "the message is in the list and counts there");
    // Nothing of the choice itself travels to the device.
    assert.deepEqual(Object.keys(notification).sort(), ["app_badge", "navigate", "title"]);
    return notification.navigate;
  };
  // A subscription from a flow may name no page. The one of the list completes a path then.
  for (const subscription of [{}, { appUrl: url }]) {
    assert.equal(opened("/dashboard", subscription, "url"), "https://nodered.example/dashboard");
    assert.equal(opened("https://status.example/", subscription, "url"), "https://status.example/");
    // Without a target there is only the page.
    assert.equal(opened(undefined, subscription, "url"), url);
    for (const tapOpens of ["list", undefined]) {
      assert.equal(opened("/dashboard", subscription, tapOpens), url);
    }
  }
});

test("what a tap opens comes from the message, then from the node, and is the list otherwise", () => {
  assert.equal(chooseTapTarget("text", undefined), "list");
  assert.equal(chooseTapTarget("text", "url"), "url");
  assert.equal(chooseTapTarget(5, "list"), "list");
  // A setting that no dialog writes.
  assert.equal(chooseTapTarget("text", "page"), "list");
  assert.equal(chooseTapTarget({ tapOpens: "url" }, "list"), "url");
  assert.equal(chooseTapTarget({ tapOpens: "list" }, "url"), "list");
  for (const unset of [undefined, null, ""]) {
    assert.equal(chooseTapTarget({ tapOpens: unset }, "url"), "url");
  }
  for (const wrong of ["URL", "page", true, 1]) {
    assert.throws(() => chooseTapTarget({ tapOpens: wrong }, "url"), /^NotificationError: notification tapOpens must be list or url$/, String(wrong));
  }
  assert.throws(() => chooseTapTarget({ tapOpens: ["url"] }), /^NotificationError: notification tapOpens must be a string$/);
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

  // The number of the server is for messages that bring none, zero included.
  const plain = buildNotification({ title: "T" });
  assert.deepEqual(JSON.parse(serializeForSubscription(plain, {}, { badge: 7 })), { notification: { title: "T", app_badge: "7" }, app_badge: "7" });
  assert.deepEqual(JSON.parse(serializeForSubscription(plain, {})), { notification: { title: "T" } });
  assert.equal(plain.app_badge, undefined, "the shared notification object stays unchanged");
  for (const badge of [3, 0]) {
    assert.equal(JSON.parse(serializeForSubscription(buildNotification({ title: "T", badge }), {}, { badge: 7 })).app_badge, String(badge));
  }
  // Whether a message fits does not depend on it.
  const room = 3073 - Buffer.byteLength(serializeForSubscription(buildNotification({ title: "T", body: "x" }), {}));
  const full = buildNotification({ title: "T", body: "x".repeat(room) });
  assert.equal(JSON.parse(serializeForSubscription(full, {}, { badge: 12 })).app_badge, "12");
  assert.throws(() => serializeForSubscription(buildNotification({ title: "T", body: "x".repeat(room + 1) }), {}), /larger than 3072/);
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
