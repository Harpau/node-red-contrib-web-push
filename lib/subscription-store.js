"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const STORE_VERSION = 1;

/**
 * Keeps the subscriptions of one web-push config node in a JSON file in the
 * Node-RED user directory. Writes are atomic (temporary file + rename) and
 * serialized, so concurrent subscribe and send calls cannot lose entries.
 */
class SubscriptionStore {
  /** `warn` receives a text when the store had to repair something on its own. */
  constructor({ filePath, maxSubscriptions = 1000, now = () => new Date(), warn = () => {} }) {
    this.filePath = filePath;
    this.maxSubscriptions = maxSubscriptions;
    this.now = now;
    this.warn = warn;
    this.entries = new Map();
    this.loaded = null;
    this.writeChain = Promise.resolve();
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
    for (const entry of list) {
      if (entry && typeof entry.endpoint === "string") {
        this.entries.set(entry.endpoint, entry);
      }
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
    const run = async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      await fs.writeFile(tempPath, snapshot, { mode: 0o600 });
      await fs.rename(tempPath, this.filePath);
    };
    this.writeChain = this.writeChain.then(run, run);
    return this.writeChain;
  }

  async list() {
    await this.load();
    return [...this.entries.values()].map((entry) => structuredClone(entry));
  }

  async count() {
    await this.load();
    return this.entries.size;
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

  /**
   * Adds or refreshes a normalized subscription. Returns "added" or "updated".
   * What the subscription does not bring, such as the device name on a
   * refresh, is kept from the entry it updates or replaces.
   */
  async upsert(subscription, { replacesEndpoint } = {}) {
    await this.load();
    const timestamp = this.now().toISOString();
    const previous = this.entries.get(subscription.endpoint)
      || (replacesEndpoint ? this.entries.get(replacesEndpoint) : undefined);

    if (!previous && this.entries.size >= this.maxSubscriptions) {
      throw new Error("subscription limit reached");
    }
    if (replacesEndpoint && replacesEndpoint !== subscription.endpoint) {
      this.entries.delete(replacesEndpoint);
    }

    this.entries.set(subscription.endpoint, {
      ...previous,
      ...subscription,
      createdAt: previous?.createdAt ?? timestamp,
      updatedAt: timestamp,
    });
    await this.persist();
    return previous ? "updated" : "added";
  }

  /** Removes subscriptions by endpoint. Returns the number of removed entries. */
  async remove(endpoints) {
    await this.load();
    let removed = 0;
    for (const endpoint of endpoints) {
      if (this.entries.delete(endpoint)) {
        removed += 1;
      }
    }
    if (removed > 0) {
      await this.persist();
    }
    return removed;
  }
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
  SubscriptionStore,
  defaultStorePath,
  describeStoreError,
};
