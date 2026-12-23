"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { MessageHistory, historyPath, parseHistorySize, recipientOf } = require("../lib/message-history");
const { createSubscription } = require("./helpers/fixtures");

const START = Date.UTC(2026, 11, 20, 12, 0, 0);
const HOUR = 3_600_000;

/** A history in a folder of its own that is only written when a test asks for it. */
function setup({ size = 3, filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "web-push-history-")), "web-push", "cfg.messages.json"), ...options } = {}) {
  const warnings = [];
  const history = new MessageHistory({ filePath, size, warn: (text) => warnings.push(text), flushDelayMs: HOUR, ...options });
  let sent = 0;
  const begin = (title, extra = {}) => {
    sent += 1;
    return history.begin({ title, ...extra }, new Date(START + sent * 1000));
  };
  return {
    history,
    filePath,
    warnings,
    begin,
    /** Sends messages one after the other to the given devices. */
    async send(devices, ...titles) {
      for (const title of titles) {
        const message = begin(title);
        for (const device of devices) {
          await history.add(message, device);
        }
      }
    },
    titles: async (device) => (await history.list(device)).map(({ title }) => title),
    file: () => JSON.parse(fs.readFileSync(filePath, "utf8")),
  };
}

test("the size is a whole number from 0 to 100, and 20 where none was set", () => {
  for (const [value, size] of [
    [undefined, 20], [null, 20], ["", 20], ["  ", 20],
    [0, 0], ["0", 0], ["10", 10], [" 15 ", 15], [100, 100],
    ["101", null], ["-1", null], ["1.5", null], ["1e1", null], ["all", null], [NaN, null], [{}, null], ["1000", null],
  ]) {
    assert.equal(parseHistorySize(value), size, JSON.stringify(value));
  }
});

test("a device is known by the secret that its push service does not have", () => {
  const device = createSubscription();
  const recipient = recipientOf(device);
  assert.match(recipient, /^[0-9a-f]{32}$/);
  // The way the secret is written does not count, and the endpoint neither.
  assert.equal(recipientOf({ keys: { auth: `${device.keys.auth}==` } }), recipient);
  assert.notEqual(recipientOf({ ...createSubscription(), endpoint: device.endpoint }), recipient);
  for (const nothing of [undefined, null, {}, { endpoint: device.endpoint }, { keys: {} }, { keys: { auth: "" } }, { keys: { auth: 42 } }, { keys: { auth: "no base64!" } }]) {
    assert.equal(recipientOf(nothing), null, JSON.stringify(nothing));
  }
});

test("each device has its own last messages, newest first", async () => {
  const { history, begin, send, titles } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  await history.add(begin("Alarm", { body: "Cellar", navigate: "https://nodered.example/ui", icon: "https://nodered.example/i.png" }), phone);
  const [alarm] = await history.list(phone);
  assert.match(alarm.id, /^[0-9a-f]{16}$/);
  assert.deepEqual(alarm, { id: alarm.id, at: "2026-12-20T12:00:01.000Z", title: "Alarm", body: "Cellar", url: "https://nodered.example/ui" });
  assert.deepEqual(await history.list(tablet), []);

  await send([phone, tablet], "One", "Two");
  await send([phone], "Three");
  // The size counts for each device, so what one gets does not push out what another got.
  assert.deepEqual(await titles(phone), ["Three", "Two", "One"]);
  assert.deepEqual(await titles(tablet), ["Two", "One"]);
  // A message to several devices is the same one, and is kept once.
  assert.equal((await history.list(phone))[1].id, (await history.list(tablet))[0].id);
  assert.equal(history.messages.length, 3);

  // What no request can name belongs to nobody.
  for (const nobody of [undefined, {}, { keys: { auth: "" } }, { keys: { auth: "constructor" } }]) {
    assert.deepEqual(await history.list(nobody), []);
  }
  await history.add(begin("Lost"), {});
  assert.equal(history.messages.length, 3);
});

test("the order is the one in which the messages were sent, whatever the clock says and however long one takes", async () => {
  const { history, titles } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  // A machine without a clock of its own starts in the past and is set later.
  const first = history.begin({ title: "First" }, new Date(START));
  const second = history.begin({ title: "Second" }, new Date(START - 40 * 24 * HOUR));
  const third = history.begin({ title: "Third" }, new Date(START + HOUR));
  await history.add(first, tablet);
  await history.add(third, phone);
  await history.add(second, phone);
  // The first one needed several attempts to this device.
  await history.add(first, phone);
  assert.deepEqual(await titles(phone), ["Third", "Second", "First"]);

  // One that is older than everything that fits is not kept for it.
  const { history: small, titles: smallTitles } = setup({ size: 1 });
  const late = small.begin({ title: "Late" }, new Date(START));
  await small.add(small.begin({ title: "Newer" }, new Date(START)), phone);
  await small.add(late, phone);
  assert.deepEqual(await smallTitles(phone), ["Newer"]);
  assert.equal(small.messages.length, 1);
});

test("the messages survive a restart, in a file that only its owner may read", async () => {
  const before = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  await before.history.add(before.begin("Alarm", { body: "Cellar", navigate: "https://nodered.example/ui" }), phone);
  await before.send([phone, tablet], "One");
  const list = await before.history.list(phone);
  // Not at once, so that frequent sending does not wear out an SD card.
  assert.equal(fs.existsSync(before.filePath), false);
  await before.history.close();

  assert.equal(fs.statSync(before.filePath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(before.filePath)), ["cfg.messages.json"]);
  const text = fs.readFileSync(before.filePath, "utf8");
  assert.equal(before.file().version, 1);
  // Neither the address of a device nor its secret is in there.
  for (const { endpoint, keys } of [phone, tablet]) {
    [endpoint, keys.auth, keys.p256dh].forEach((secret) => assert.equal(text.includes(secret), false));
  }

  const after = setup({ filePath: before.filePath });
  assert.deepEqual(await after.history.list(phone), list);
  await after.send([phone], "Two", "Three");
  assert.deepEqual(await after.titles(phone), ["Three", "Two", "One"]);
  assert.deepEqual(await after.titles(tablet), ["One"]);
  await after.history.close();

  // A smaller size counts for what is there already as well.
  const smaller = setup({ filePath: before.filePath, size: 1 });
  assert.deepEqual(await smaller.titles(phone), ["Three"]);
  assert.deepEqual(await smaller.titles(tablet), ["One"]);
  assert.deepEqual([...before.warnings, ...after.warnings, ...smaller.warnings], []);
});

test("the file is written some time after a message, and once for several", async () => {
  const { history, send, file, filePath } = setup({ flushDelayMs: 20 });
  const phone = createSubscription();
  await send([phone], "One", "Two");
  assert.equal(fs.existsSync(filePath), false);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await history.save();
  assert.deepEqual(file().messages.map(({ title }) => title), ["One", "Two"]);

  // Nothing new, nothing to write.
  fs.rmSync(filePath);
  await history.save();
  await history.close();
  assert.equal(fs.existsSync(filePath), false);
  // The node that takes over reads the file, so nothing is written any more.
  await send([phone], "Three");
  assert.equal(history.flushTimer, null);
});

test("a file that is no history is reported and does not stand in the way", async () => {
  for (const [content, cause] of [["{not json", "SyntaxError"], ["null", "TypeError"], ['{"version":1}', "TypeError"]]) {
    const { history, filePath, warnings, send, titles, file } = setup();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    const phone = createSubscription();
    assert.deepEqual(await history.list(phone), []);
    // Named by its kind only: the text of such an error can quote the file.
    assert.deepEqual(warnings, [`message history could not be read, it starts empty: unexpected error (${cause})`]);
    await send([phone], "One");
    assert.deepEqual(await titles(phone), ["One"]);
    await history.close();
    assert.equal(file().messages.length, 1);
  }

  // Single entries that cannot be used are left out.
  const { history, filePath, warnings } = setup();
  const phone = createSubscription();
  const good = { id: "a", at: "2026-12-20T12:00:00.000Z", title: "Good", devices: [recipientOf(phone)] };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, messages: [null, "text", {}, { ...good, id: 5 }, { ...good, at: 5 }, { ...good, title: 5 }, { ...good, devices: "all" }, { ...good, body: 5, url: {} }] }));
  assert.deepEqual(await history.list(phone), [{ id: "a", at: good.at, title: "Good", body: undefined, url: undefined }]);
  assert.deepEqual(warnings, []);
});

test("a file that cannot be written is reported once per cause and tried again", async () => {
  const { history, filePath, warnings, send, file } = setup();
  const phone = createSubscription();
  // A file in the place of the folder: nothing can be written below it.
  fs.writeFileSync(path.dirname(filePath), "in the way");
  await history.list(phone);
  warnings.length = 0;
  await send([phone], "One");
  await history.save();
  await history.save();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^message history could not be written: E[A-Z]+: /);

  fs.rmSync(path.dirname(filePath));
  await history.save();
  assert.deepEqual(file().messages.map(({ title }) => title), ["One"]);
  assert.equal(warnings.length, 1);

  // After it worked in between, the same cause is news again.
  fs.rmSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(path.dirname(filePath), "in the way");
  await send([phone], "Two");
  await history.save();
  assert.deepEqual(warnings, [warnings[0], warnings[0]]);
});

test("a device takes a message out of its own list only", async () => {
  const { history, send, titles, file } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  await send([phone, tablet], "One", "Two");
  await send([phone], "Three");
  await history.save();
  const [three, two] = await history.list(phone);

  await history.remove(phone, two.id);
  assert.deepEqual(await titles(phone), ["Three", "One"]);
  assert.deepEqual(await titles(tablet), ["Two", "One"]);
  // The last device that had it takes the text along, also in the file.
  await history.remove(phone, three.id);
  await history.save();
  assert.deepEqual(file().messages.map(({ title, devices }) => [title, devices.length]), [["One", 2], ["Two", 1]]);

  // What the device does not have (any more), and who is no device: nothing changes, nothing is written.
  for (const [device, id] of [[phone, two.id], [phone, "unknown"], [phone, undefined], [createSubscription(), two.id], [{}, two.id], [undefined, two.id]]) {
    await history.remove(device, id);
    assert.equal(history.unsaved, false);
  }
  assert.deepEqual(await titles(tablet), ["Two", "One"]);
  // The place that became free is for a new message, not for one that had fallen out.
  await send([phone], "Four");
  assert.deepEqual(await titles(phone), ["Four", "One"]);

  // Also right after a start, when the file has not been read yet.
  await history.close();
  const after = setup({ filePath: history.filePath });
  await after.history.remove(tablet, two.id);
  assert.deepEqual(await after.titles(tablet), ["One"]);
});

test("the number for the icon counts what the device has not seen in its list", async () => {
  const { history, begin, send } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  // What the number would be for a message that is not sent after all.
  const next = async (device) => {
    const message = begin("Next");
    const number = await history.expect(message, device);
    history.withdraw(message, device);
    return number;
  };
  assert.equal(await next(phone), 1);
  await send([phone, tablet], "One");
  await send([phone], "Two");
  assert.deepEqual([await next(phone), await next(tablet)], [3, 2]);

  // Whoever looks at the list has seen all of it, on this device.
  assert.equal(await history.markSeen(phone), 0);
  assert.deepEqual([await next(phone), await next(tablet)], [1, 2]);
  assert.equal(await history.markSeen(createSubscription()), 0);
  assert.deepEqual([await next(phone), await next(tablet)], [1, 2]);

  // The number is never higher than what the list can show.
  await send([phone], "Three", "Four", "Five", "Six");
  assert.equal(await next(phone), 3);
  // A message that was deleted, or had to make room, counts no more.
  await history.remove(phone, (await history.list(phone))[0].id);
  assert.equal(await next(phone), 3);
  await history.remove(phone, (await history.list(phone))[0].id);
  assert.equal(await next(phone), 2);

  // Also where another device keeps the message.
  await history.markSeen(phone);
  await send([phone, tablet], "Seven");
  await history.remove(phone, (await history.list(phone))[0].id);
  assert.equal(await next(phone), 1);

  // Without the secret there is no list, and so no number.
  assert.equal(await history.expect(begin("Nobody"), {}), undefined);
  assert.equal(await history.markSeen({}), 0);
});

test("messages on their way at the same time count for each other, for as long as they are on their way", async () => {
  const { history, begin } = setup({ size: 20 });
  const [phone, tablet] = [createSubscription(), createSubscription()];
  const [first, second, third] = ["First", "Second", "Third"].map((title) => begin(title));
  assert.deepEqual(await Promise.all([first, second, third].map((message) => history.expect(message, phone))), [1, 2, 3]);
  assert.equal(await history.expect(first, tablet), 1);
  // The same message again, as after a pause: it counts once.
  assert.equal(await history.expect(first, phone), 3);

  // One arrives, one fails, and one is still waiting for its answer.
  await history.add(first, phone);
  history.withdraw(first, phone);
  history.withdraw(second, phone);
  history.withdraw(second, phone);
  const fourth = begin("Fourth");
  assert.equal(await history.expect(fourth, phone), 3);
  await history.add(third, phone);
  await history.add(fourth, phone);
  assert.equal(await history.expect(begin("Fifth"), phone), 4);
  history.withdraw(first, tablet);
  assert.equal(await history.expect(begin("Sixth"), tablet), 1);
});

test("a number that a flow has set is left alone until a message without one follows", async () => {
  const { history, begin, filePath, file } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  const deliver = async (device, extra) => {
    const message = begin("Windows", extra);
    const number = await history.expect(message, device);
    await history.add(message, device);
    return number;
  };
  assert.equal(await deliver(phone, { app_badge: "3" }), undefined);
  assert.equal(await history.markSeen(phone), undefined);
  assert.equal(await history.markSeen(tablet), 0);
  // The message itself is one that can be unread, like every other.
  assert.equal(await deliver(tablet, { app_badge: "0" }), undefined);
  assert.equal(await deliver(tablet), 2);
  assert.equal(await history.markSeen(tablet), 0);

  // Also after a restart, and until the device is gone.
  await history.close();
  assert.deepEqual(file().flowBadges, [recipientOf(phone)]);
  const after = setup({ filePath });
  assert.equal(await after.history.markSeen(phone), undefined);
  const [only] = await after.history.list(phone);
  await after.history.remove(phone, only.id);
  await after.history.save();
  await after.history.keepOnly([tablet]);
  assert.equal(await after.history.markSeen(phone), 0);
  await after.history.save();
  assert.deepEqual(after.file().flowBadges, []);
});

test("what was not seen survives a restart, and what an older version has kept counts as seen", async () => {
  const { history, send, filePath, file } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  await send([phone, tablet], "One", "Two");
  await history.markSeen(tablet);
  await history.close();
  assert.deepEqual(file().messages.map(({ unread }) => unread), [[recipientOf(phone)], [recipientOf(phone)]]);
  const after = setup({ filePath });
  assert.deepEqual([await after.history.expect(after.begin("Three"), phone), await after.history.expect(after.begin("Three"), tablet)], [3, 1]);
  // Seeing is written like everything else, and only where there was something to see.
  await after.history.markSeen(tablet);
  assert.equal(after.history.unsaved, false);
  await after.history.markSeen(phone);
  assert.equal(after.history.unsaved, true);

  const older = file();
  delete older.flowBadges;
  older.messages.forEach((message) => { delete message.unread; });
  fs.writeFileSync(filePath, JSON.stringify(older));
  const updated = setup({ filePath });
  assert.deepEqual(await updated.titles(phone), ["Two", "One"]);
  assert.equal(await updated.history.expect(updated.begin("Three"), phone), 1);
  assert.deepEqual(updated.warnings, []);
});

test("the messages of devices that are gone are forgotten", async () => {
  const { history, send, titles, file } = setup();
  const [phone, tablet] = [createSubscription(), createSubscription()];
  await send([phone, tablet], "Both");
  await send([tablet], "Tablet");
  await history.save();
  await history.keepOnly([phone, tablet]);
  assert.equal(history.unsaved, false);

  await history.keepOnly([phone]);
  assert.deepEqual(await titles(phone), ["Both"]);
  assert.deepEqual(await titles(tablet), []);
  await history.close();
  assert.deepEqual(file().messages.map(({ title, devices }) => [title, devices]), [["Both", [recipientOf(phone)]]]);
});

test("a history that is switched off leaves nothing behind", async () => {
  const before = setup();
  const phone = createSubscription();
  await before.send([phone], "One");
  await before.history.close();

  const after = setup({ filePath: before.filePath, size: 0 });
  await after.history.erase();
  assert.equal(fs.existsSync(before.filePath), false);
  assert.deepEqual(await after.history.list(phone), []);
  // There may have been none.
  await after.history.erase();
  await after.history.close();
  assert.deepEqual(after.warnings, []);
  assert.equal(fs.existsSync(before.filePath), false);

  // A folder in its place cannot be deleted like a file.
  fs.mkdirSync(before.filePath);
  await after.history.erase();
  assert.equal(after.warnings.length, 1);
  assert.match(after.warnings[0], /^message history could not be deleted: /);
});

test("the history lies next to the store, and a secret never stands in for another one", () => {
  assert.equal(historyPath(path.join("data", "web-push", "a1b2.c3.json")), path.join("data", "web-push", "a1b2.c3.messages.json"));
  // Truncated, but still far too long to be found by trying.
  const auth = crypto.randomBytes(16).toString("base64url");
  assert.equal(recipientOf({ keys: { auth } }).length * 4, 128);
});
