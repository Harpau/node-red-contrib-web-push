"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

const { buildTestNotification } = require("../lib/delivery");
const { logTime, timeOfDay } = require("../lib/log-time");

// Local times, as the Node-RED log writes them.
const morning = new Date(2026, 0, 5, 7, 3, 9);
const afternoon = new Date(2026, 11, 20, 14, 32, 5);

test("times are written like in the Node-RED log", () => {
  assert.equal(timeOfDay(morning), "07:03:09");
  assert.equal(timeOfDay(afternoon), "14:32:05");
  assert.equal(timeOfDay(new Date(2026, 5, 1, 0, 0, 0)), "00:00:00");
  assert.equal(logTime(morning), "5 Jan 07:03:09");
  assert.equal(logTime(afternoon), "20 Dec 14:32:05");
});

test("times are the local times of the machine, wherever it stands", () => {
  // A process five and a half hours ahead of UTC: the day, the hour and the
  // minutes all differ from the ones of UTC.
  const script = `
    const { logTime, timeOfDay } = require("./lib/log-time");
    const date = new Date(Date.UTC(2026, 11, 20, 20, 2, 5));
    console.log(JSON.stringify([timeOfDay(date), logTime(date)]));`;
  const output = execFileSync(process.execPath, ["-e", script], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, TZ: "Asia/Kolkata" },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(output), ["01:32:05", "21 Dec 01:32:05"]);
});

test("the test notification of the device list names itself in English, with day and time", () => {
  const { notification, sendOptions } = buildTestNotification(afternoon);
  assert.deepEqual(notification, { title: "Node-RED", body: "Test notification (20 Dec 14:32:05)", tag: "web-push-test" });
  // A test that arrives hours later would only confuse.
  assert.deepEqual(sendOptions, { TTL: 300, urgency: "high" });
});

test("the test notification of a subscription page carries the title and the words of that page", () => {
  const { notification, sendOptions } = buildTestNotification(afternoon, { title: "Haus", text: "Testnachricht" });
  // The device shows the day by itself, so the time is enough.
  assert.deepEqual(notification, { title: "Haus", body: "Testnachricht (14:32:05)", tag: "web-push-test" });
  assert.deepEqual(sendOptions, { TTL: 300, urgency: "high" });
  // Each part falls back on its own.
  assert.deepEqual(buildTestNotification(morning, { title: "Haus" }).notification, { title: "Haus", body: "Test notification (5 Jan 07:03:09)", tag: "web-push-test" });
  assert.deepEqual(buildTestNotification(morning, { text: "Testnachricht" }).notification, { title: "Node-RED", body: "Testnachricht (07:03:09)", tag: "web-push-test" });
  assert.deepEqual(buildTestNotification(morning, {}).notification, buildTestNotification(morning).notification);
});
