"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const STORE_VERSION = 1;
const ID_PATTERN = /^[0-9a-f]{16}$/;
// Delivery times change with every notification. They are written at most
// this often, so that frequent sending does not wear out an SD card.
const STATS_FLUSH_DELAY_MS = 30_000;
const MAX_ERROR_LENGTH = 200;

/**
 * Keeps the subscriptions of one web-push config node in a JSON file in the
 * Node-RED user directory. Writes are atomic (temporary file + rename) and
 * serialized, so concurrent subscribe and send calls cannot lose entries.
 *
 * Next to what the device sent (endpoint, keys, name, app URL) an entry holds
 * what this side knows about it: an id for lists, whether it is blocked, and
 * when notifications for it were last accepted or refused. A device cannot
 * set any of that.
 */
class SubscriptionStore {
  /** `warn` receives a text when the store had to repair something on its own. */
  constructor({
    filePath,
    maxSubscriptions = 1000,
    now = () => new Date(),
    warn = () => {},
    statsFlushDelayMs = STATS_FLUSH_DELAY_MS,
  }) {
    this.filePath = filePath;
    this.maxSubscriptions = maxSubscriptions;
    this.now = now;
    this.warn = warn;
    this.statsFlushDelayMs = statsFlushDelayMs;
    this.entries = new Map();
    this.loaded = null;
    this.writeChain = Promise.resolve();
    this.listeners = new Set();
    // True while the entries hold something that no write has picked up yet.
    this.unsaved = false;
    this.flushTimer = null;
    this.closed = false;
    this.reportedWriteError = undefined;
  }

  load() {
    if (!this.loaded) {
      // A failed read is not kept: the next call tries again, so the store
      // works again as soon as the cause is fixed.
      this.loaded = this.readFile().catch((error) => {
        this.loaded = null;
        throw error;
      });
    }
    return this.loaded;
  }

  async readFile() {
    let raw;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") {
        return;
      }
      throw error;
    }

    const list = parseStoreFile(raw);
    if (!list) {
      await this.setAside();
      return;
    }
    const ids = new Set();
    let idsAdded = false;
    for (const entry of list) {
      if (entry && typeof entry.endpoint === "string") {
        // Entries written before version 0.5.0 have no id yet.
        if (typeof entry.id !== "string" || !ID_PATTERN.test(entry.id) || ids.has(entry.id)) {
          entry.id = createId((id) => ids.has(id));
          idsAdded = true;
        }
        ids.add(entry.id);
        this.entries.set(entry.endpoint, entry);
      }
    }
    if (idsAdded) {
      this.saveLater();
    }
  }

  /**
   * Moves a file that cannot be read as a store out of the way. It then
   * neither blocks the nodes nor gets overwritten by the next write.
   */
  async setAside() {
    const stamp = this.now().toISOString().replace(/[-:.]/g, "");
    const target = `${this.filePath}.broken-${stamp}`;
    await fs.rename(this.filePath, target);
    this.warn(
      `subscription store ${path.basename(this.filePath)} was not readable as a store and was moved to `
      + `${path.basename(target)}; the store starts empty and devices have to subscribe again`,
    );
  }

  persist() {
    const snapshot = JSON.stringify(
      { version: STORE_VERSION, subscriptions: [...this.entries.values()] },
      null,
      2,
    );
    // The snapshot holds everything, so nothing is left for a later write.
    this.unsaved = false;
    clearTimeout(this.flushTimer);
    this.flushTimer = null;

    const run = async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      await fs.writeFile(tempPath, snapshot, { mode: 0o600 });
      await fs.rename(tempPath, this.filePath);
      this.reportedWriteError = undefined;
    };
    this.writeChain = this.writeChain.then(run, run);
    return this.writeChain;
  }

  /**
   * Notes that the entries changed in a way that may wait for the next write:
   * delivery times, or ids added to entries of an older version.
   */
  saveLater() {
    this.unsaved = true;
    if (this.closed || this.flushTimer) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.saveUnsaved();
    }, this.statsFlushDelayMs);
    this.flushTimer.unref?.();
  }

  /** Writes what saveLater() noted. Nobody waits for this write, so a failure goes to `warn`, once per cause. */
  async saveUnsaved() {
    if (!this.unsaved) {
      return;
    }
    try {
      await this.persist();
    } catch (error) {
      // Kept for the next write. There is no retry on a timer: the next
      // change or the closing of the store tries again.
      this.unsaved = true;
      const text = describeStoreError(error);
      if (text !== this.reportedWriteError) {
        this.reportedWriteError = text;
        this.warn(`subscription store could not be written: ${text}`);
      }
    }
  }

  /**
   * Writes what is still waiting and stops the timer for later writes. The
   * config node calls this when it closes: its successor reads the file, so
   * no write of this store may follow on its own.
   */
  async close() {
    this.closed = true;
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    await this.saveUnsaved();
    await this.writeChain.catch(() => undefined);
    this.listeners.clear();
  }

  /**
   * Calls `listener` whenever a device was added, removed, blocked, unblocked
   * or renamed and the file was written. Returns a function that ends this.
   */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notifyListeners() {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // A listener must not break the store.
      }
    }
  }

  async list() {
    await this.load();
    return [...this.entries.values()].map((entry) => structuredClone(entry));
  }

  async count() {
    await this.load();
    return this.entries.size;
  }

  /** How many entries there are, and how many of them are blocked. */
  async counts() {
    await this.load();
    let blocked = 0;
    for (const entry of this.entries.values()) {
      if (entry.blocked === true) {
        blocked += 1;
      }
    }
    return { total: this.entries.size, blocked };
  }

  async has(endpoint) {
    await this.load();
    return this.entries.has(endpoint);
  }

  /** Returns a copy of the stored entry for an endpoint, or undefined. */
  async get(endpoint) {
    await this.load();
    const entry = this.entries.get(endpoint);
    return entry ? structuredClone(entry) : undefined;
  }

  /** Returns a copy of the stored entry with this id, or undefined. */
  async getById(id) {
    await this.load();
    const entry = this.findById(id);
    return entry ? structuredClone(entry) : undefined;
  }

  findById(id) {
    if (typeof id !== "string") {
      return undefined;
    }
    for (const entry of this.entries.values()) {
      if (entry.id === id) {
        return entry;
      }
    }
    return undefined;
  }

  /**
   * Adds or refreshes a normalized subscription. Returns "added" or "updated".
   * What the subscription does not bring, such as the device name on a
   * refresh, is kept from the entry it updates or replaces. So is everything
   * a device cannot set: its id, the block and the delivery times.
   */
  async upsert(subscription, options) {
    return (await this.upsertEntry(subscription, options)).result;
  }

  /**
   * Like upsert(), but returns `{ result, entry, replaced }`: a copy of the
   * entry as it is stored now, and whether it took the place of the entry
   * that `replacesEndpoint` names.
   */
  async upsertEntry(subscription, { replacesEndpoint } = {}) {
    await this.load();
    const timestamp = this.now().toISOString();
    const own = this.entries.get(subscription.endpoint);
    const other = replacesEndpoint && replacesEndpoint !== subscription.endpoint
      ? this.entries.get(replacesEndpoint)
      : undefined;
    const previous = own || other;

    if (!previous && this.entries.size >= this.maxSubscriptions) {
      throw new Error("subscription limit reached");
    }
    if (other) {
      this.entries.delete(replacesEndpoint);
    }

    const entry = { ...previous, endpoint: subscription.endpoint, keys: subscription.keys };
    // Only the device list lifts a block: whoever takes the place of a
    // blocked entry is blocked as well, also with an entry of its own.
    if (other?.blocked === true) {
      entry.blocked = true;
    }
    // A blocked device keeps the name it had when it was blocked. Otherwise
    // it could take the name of another device while it waits in the list.
    if (entry.blocked !== true) {
      for (const key of ["name", "appUrl"]) {
        if (typeof subscription[key] === "string") {
          entry[key] = subscription[key];
        }
      }
    }
    // Refusals belong to the subscription they were sent to, not to its successor.
    if (!own && other) {
      clearFailures(entry);
    }
    entry.id = previous?.id ?? createId((id) => Boolean(this.findById(id)));
    entry.createdAt = previous?.createdAt ?? timestamp;
    entry.updatedAt = timestamp;

    this.entries.set(subscription.endpoint, entry);
    const outcome = { result: previous ? "updated" : "added", entry: structuredClone(entry), replaced: Boolean(other) };
    await this.persist();
    this.notifyListeners();
    return outcome;
  }

  /** Removes subscriptions by endpoint. Returns the number of removed entries. */
  async remove(endpoints) {
    return (await this.removeEntries(endpoints)).length;
  }

  /**
   * Removes subscriptions by endpoint and returns the removed entries.
   * `unlessBlocked` leaves blocked entries where they are: a device must not
   * lift its block by unsubscribing.
   */
  async removeEntries(endpoints, { unlessBlocked = false } = {}) {
    await this.load();
    const removed = [];
    for (const endpoint of endpoints) {
      const entry = this.entries.get(endpoint);
      if (entry && !(unlessBlocked && entry.blocked === true)) {
        this.entries.delete(endpoint);
        removed.push(entry);
      }
    }
    return this.finishChange(removed);
  }

  /** Removes the entries with these ids and returns them. */
  async removeByIds(ids) {
    await this.load();
    const removed = this.entriesWithIds(ids);
    for (const entry of removed) {
      this.entries.delete(entry.endpoint);
    }
    return this.finishChange(removed);
  }

  /**
   * Blocks or unblocks the entries with these ids and returns them as they
   * are afterwards. Nothing is sent to a blocked entry, and it stays in the
   * store until it is removed by its id.
   */
  async setBlocked(ids, blocked) {
    await this.load();
    const matched = this.entriesWithIds(ids);
    const changed = [];
    for (const entry of matched) {
      if ((entry.blocked === true) !== blocked) {
        if (blocked) {
          entry.blocked = true;
        } else {
          delete entry.blocked;
        }
        changed.push(entry);
      }
    }
    await this.finishChange(changed);
    return matched.map((entry) => structuredClone(entry));
  }

  /**
   * Sets the name of the entry with this id; `undefined` removes the name.
   * Returns the entry as it is afterwards, or undefined when there is none.
   */
  async rename(id, name) {
    await this.load();
    const entry = this.findById(id);
    if (!entry) {
      return undefined;
    }
    if (entry.name !== name) {
      if (name === undefined) {
        delete entry.name;
      } else {
        entry.name = name;
      }
      await this.finishChange([entry]);
    }
    return structuredClone(entry);
  }

  /**
   * Notes for each endpoint whether its push service accepted a notification
   * (`ok`) or why it did not (`error`). Failures are counted until the next
   * success. Endpoints the store does not hold are skipped.
   */
  async recordDeliveries(outcomes) {
    await this.load();
    const timestamp = this.now().toISOString();
    let changed = false;
    for (const { endpoint, ok, error } of outcomes) {
      const entry = this.entries.get(endpoint);
      if (!entry) {
        continue;
      }
      if (ok) {
        entry.lastSuccessAt = timestamp;
        clearFailures(entry);
      } else {
        entry.failures = failureCount(entry) + 1;
        entry.lastFailureAt = timestamp;
        entry.lastError = String(error ?? "failed").slice(0, MAX_ERROR_LENGTH);
      }
      changed = true;
    }
    if (changed) {
      this.saveLater();
    }
  }

  entriesWithIds(ids) {
    const wanted = new Set(ids);
    return [...this.entries.values()].filter((entry) => wanted.has(entry.id));
  }

  /** Writes the file and tells the listeners when `changed` names entries. Returns copies of them. */
  async finishChange(changed) {
    const copies = changed.map((entry) => structuredClone(entry));
    if (changed.length > 0) {
      await this.persist();
      this.notifyListeners();
    }
    return copies;
  }
}

function createId(isTaken) {
  let id;
  do {
    id = crypto.randomBytes(8).toString("hex");
  } while (isTaken(id));
  return id;
}

function failureCount(entry) {
  return Number.isInteger(entry.failures) && entry.failures > 0 ? entry.failures : 0;
}

function clearFailures(entry) {
  delete entry.failures;
  delete entry.lastFailureAt;
  delete entry.lastError;
}

/** The subscriptions of a store file, or null when the text is not a store. */
function parseStoreFile(raw) {
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data?.subscriptions) ? data.subscriptions : null;
  } catch {
    return null;
  }
}

function defaultStorePath(userDir, configNodeId) {
  const safeId = String(configNodeId).replace(/[^A-Za-z0-9_.-]/g, "_");
  return path.join(userDir, "web-push", `${safeId}.json`);
}

/**
 * Text of a store failure for the log. File system errors name the call and
 * the path; anything else is only named by its kind, so that no file content
 * can end up in a log.
 */
function describeStoreError(error) {
  if (typeof error?.code === "string" && typeof error?.syscall === "string") {
    return error.message;
  }
  return `unexpected error (${error?.name || "unknown"})`;
}

module.exports = {
  ID_PATTERN,
  STATS_FLUSH_DELAY_MS,
  SubscriptionStore,
  defaultStorePath,
  describeStoreError,
  failureCount,
};
