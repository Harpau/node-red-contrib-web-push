"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const { writePrivateFile } = require("./atomic-file");
const { decodeBase64Url } = require("./base64url");
const { describeStoreError } = require("./subscription-store");

const HISTORY_VERSION = 1;
const DEFAULT_HISTORY_SIZE = 20;
const MAX_HISTORY_SIZE = 100;
// Like the delivery times of the subscription store: written at most this
// often, so that frequent sending does not wear out an SD card.
const FLUSH_DELAY_MS = 30_000;

/**
 * How many messages are kept for each device, as a config node names it.
 * 0 switches the history off, and nothing at all means the default. Returns
 * null for anything that is no whole number from 0 to 100.
 */
function parseHistorySize(value) {
  const text = String(value ?? "").trim();
  if (text === "") {
    return DEFAULT_HISTORY_SIZE;
  }
  const size = /^\d{1,3}$/.test(text) ? Number(text) : Number.NaN;
  return size <= MAX_HISTORY_SIZE ? size : null;
}

/**
 * What stands for a device in the history: a digest of the secret that
 * messages for it are encrypted with. Its push service carries the messages
 * and knows the endpoint, but not that secret. So whoever only knows the
 * endpoint cannot read here what the encryption kept from them, and a device
 * that comes with new keys starts with an empty history. Returns null where
 * there is no such secret.
 */
function recipientOf(subscription) {
  const secret = decodeBase64Url(subscription?.keys?.auth);
  return secret ? crypto.createHash("sha256").update(secret).digest("hex").slice(0, 32) : null;
}

/**
 * Keeps the last messages of each device of one web-push config node, for
 * the list on the subscription page. A message to many devices is kept once,
 * with the devices that it went to.
 *
 * The history is a convenience: whatever goes wrong with its file is told to
 * `warn`, once per cause, and no message is held up by it. Nothing here
 * rejects.
 */
class MessageHistory {
  constructor({ filePath, size, warn = () => {}, flushDelayMs = FLUSH_DELAY_MS }) {
    this.filePath = filePath;
    this.size = size;
    this.warn = warn;
    this.flushDelayMs = flushDelayMs;
    // Oldest first, in the order in which the messages were begun. The clock
    // does not decide: a machine without one of its own starts in the past.
    this.messages = [];
    this.begun = 0;
    this.loaded = null;
    this.writeChain = Promise.resolve();
    this.unsaved = false;
    this.flushTimer = null;
    this.closed = false;
    this.reportedError = undefined;
  }

  report(action, error) {
    const text = `message history could not be ${action}: ${describeStoreError(error)}`;
    if (text !== this.reportedError) {
      this.reportedError = text;
      this.warn(text);
    }
  }

  load() {
    this.loaded ??= this.readFile();
    return this.loaded;
  }

  async readFile() {
    try {
      const { messages } = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      this.messages = messages.filter(isStoredMessage).map(({ id, at, title, body, url, devices }) => ({
        order: 0,
        id,
        at,
        title,
        body: optionalText(body),
        url: optionalText(url),
        devices: new Set(devices),
      }));
    } catch (error) {
      if (error.code !== "ENOENT") {
        this.report("read, it starts empty", error);
      }
    }
    // The size may be a smaller one than at the last start.
    const devices = new Set(this.messages.flatMap((message) => [...message.devices]));
    devices.forEach((device) => this.trim(device));
  }

  /**
   * A message that is about to be sent. It has its place in the order from
   * now on and is kept once add() names a device for it.
   */
  begin(notification, date) {
    this.begun += 1;
    return {
      order: this.begun,
      id: crypto.randomBytes(8).toString("hex"),
      at: date.toISOString(),
      title: notification.title,
      body: notification.body,
      url: notification.navigate,
      devices: new Set(),
    };
  }

  /** Notes that the message went to the device with this subscription. */
  async add(message, subscription) {
    const device = recipientOf(subscription);
    await this.load();
    if (!device) {
      return;
    }
    message.devices.add(device);
    if (!this.messages.includes(message)) {
      // Behind everything that was begun before it: a message that needed
      // several attempts comes here after a newer one.
      const later = this.messages.findIndex(({ order }) => order > message.order);
      this.messages.splice(later === -1 ? this.messages.length : later, 0, message);
    }
    this.trim(device);
    this.saveLater();
  }

  /** Takes the device off its oldest messages, down to the size, and drops messages that are left without one. */
  trim(device) {
    let kept = 0;
    for (const message of this.messages.toReversed()) {
      if (message.devices.has(device)) {
        kept += 1;
        if (kept > this.size) {
          message.devices.delete(device);
        }
      }
    }
    this.messages = this.messages.filter((message) => message.devices.size > 0);
  }

  /** The messages of the device with this subscription, newest first. */
  async list(subscription) {
    const device = recipientOf(subscription);
    await this.load();
    return this.messages
      .filter((message) => message.devices.has(device))
      .map(({ id, at, title, body, url }) => ({ id, at, title, body, url }))
      .reverse();
  }

  /**
   * Takes one message out of the list of the device with this subscription.
   * Other devices that it went to keep it. Nothing happens where the device
   * does not have the message (any more).
   */
  async remove(subscription, id) {
    const device = recipientOf(subscription);
    await this.load();
    const message = this.messages.find((candidate) => candidate.id === id);
    if (message?.devices.delete(device)) {
      this.messages = this.messages.filter(({ devices }) => devices.size > 0);
      this.saveLater();
    }
  }

  /** Forgets the messages of every device that is not among these subscriptions. */
  async keepOnly(subscriptions) {
    const known = new Set(subscriptions.map(recipientOf));
    await this.load();
    let changed = false;
    for (const { devices } of this.messages) {
      for (const device of devices) {
        if (!known.has(device)) {
          devices.delete(device);
          changed = true;
        }
      }
    }
    if (changed) {
      this.messages = this.messages.filter((message) => message.devices.size > 0);
      this.saveLater();
    }
  }

  saveLater() {
    this.unsaved = true;
    if (this.closed || this.flushTimer) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.save();
    }, this.flushDelayMs);
    this.flushTimer.unref?.();
  }

  save() {
    if (this.unsaved) {
      this.unsaved = false;
      const messages = this.messages.map(({ id, at, title, body, url, devices }) => ({ id, at, title, body, url, devices: [...devices] }));
      const text = JSON.stringify({ version: HISTORY_VERSION, messages }, null, 2);
      this.writeChain = this.writeChain.then(() => writePrivateFile(this.filePath, text)).then(
        () => { this.reportedError = undefined; },
        (error) => {
          // Kept for the next write, which the next message or the closing starts.
          this.unsaved = true;
          this.report("written", error);
        },
      );
    }
    return this.writeChain;
  }

  /** Writes what is still waiting. The node that takes over reads the file, so no write may follow. */
  async close() {
    this.closed = true;
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    await this.writeChain;
    await this.save();
  }

  /** Forgets everything, also what an earlier start has left in the file. */
  erase() {
    this.messages = [];
    this.loaded = Promise.resolve();
    // Part of the chain, because the node that takes over may want a history
    // again: close() waits until the file is gone.
    this.writeChain = this.writeChain
      .then(() => fs.rm(this.filePath, { force: true }))
      .catch((error) => this.report("deleted", error));
    return this.writeChain;
  }
}

function optionalText(value) {
  return typeof value === "string" ? value : undefined;
}

function isStoredMessage(message) {
  return typeof message?.id === "string"
    && typeof message.at === "string"
    && typeof message.title === "string"
    && Array.isArray(message.devices);
}

/** The history lies next to the subscriptions of the same config node. */
function historyPath(storePath) {
  const { dir, name } = path.parse(storePath);
  return path.join(dir, `${name}.messages.json`);
}

module.exports = {
  DEFAULT_HISTORY_SIZE,
  MAX_HISTORY_SIZE,
  MessageHistory,
  historyPath,
  parseHistorySize,
  recipientOf,
};
