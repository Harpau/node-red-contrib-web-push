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
  constructor({ filePath, maxSubscriptions = 1000, now = () => new Date() }) {
    this.filePath = filePath;
    this.maxSubscriptions = maxSubscriptions;
    this.now = now;
    this.entries = new Map();
    this.loaded = null;
    this.writeChain = Promise.resolve();
  }

  load() {
    if (!this.loaded) {
      this.loaded = this.readFile();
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

    const data = JSON.parse(raw);
    const list = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
    for (const entry of list) {
      if (entry && typeof entry.endpoint === "string") {
        this.entries.set(entry.endpoint, entry);
      }
    }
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

  /** Adds or refreshes a normalized subscription. Returns "added" or "updated". */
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

function defaultStorePath(userDir, configNodeId) {
  const safeId = String(configNodeId).replace(/[^A-Za-z0-9_.-]/g, "_");
  return path.join(userDir, "web-push", `${safeId}.json`);
}

module.exports = {
  SubscriptionStore,
  defaultStorePath,
};
