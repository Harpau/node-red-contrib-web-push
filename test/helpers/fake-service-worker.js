"use strict";

const vm = require("node:vm");

const { renderServiceWorker } = require("../../lib/client-assets");

// Runs the service worker of the subscribe app with stand-ins for the few
// objects it uses, and lets a test send events to it. This is no browser: it
// checks what the script does with a message, not how a notification looks.

/** A plain copy: objects from the script's context have their own prototypes. */
function copy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/** The `data` of a push event that carries the given text. */
function pushData(text) {
  return { json: () => JSON.parse(text), text: () => text };
}

/**
 * Starts the script. `badgeApi` says whether the browser can set a badge,
 * `windows` are the open windows of the app, and `renewed` is the
 * subscription the browser hands out when the script asks for a new one.
 */
function startServiceWorker({
  publicKey,
  scope = "https://nodered.example/push/",
  badgeApi = true,
  failBadge = false,
  windows = [],
  renewed = null,
} = {}) {
  const listeners = new Map();
  const state = {
    shown: [],
    badge: [],
    fetches: [],
    opened: [],
    subscribeCalls: [],
    skippedWaiting: 0,
    claimed: 0,
  };

  const badgeCall = (entry) => {
    state.badge.push(entry);
    return failBadge ? Promise.reject(new Error("badge failed")) : Promise.resolve();
  };
  const navigator = badgeApi
    ? { setAppBadge: (count) => badgeCall(["set", count]), clearAppBadge: () => badgeCall(["clear"]) }
    : {};

  const self = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    skipWaiting: () => { state.skippedWaiting += 1; },
    navigator,
    registration: {
      scope,
      showNotification: async (title, options) => { state.shown.push({ title, options: copy(options) }); },
      pushManager: {
        subscribe: async (options) => {
          state.subscribeCalls.push({
            userVisibleOnly: options.userVisibleOnly,
            applicationServerKey: Buffer.from(options.applicationServerKey),
          });
          return renewed;
        },
      },
    },
    clients: {
      claim: async () => { state.claimed += 1; },
      matchAll: async () => windows,
      openWindow: async (url) => { state.opened.push(url); },
    },
  };

  const sandbox = {
    self,
    atob,
    URL,
    fetch: async (url, options) => {
      state.fetches.push({
        url: String(url),
        method: options.method,
        headers: copy(options.headers),
        credentials: options.credentials,
        body: JSON.parse(options.body),
      });
      return { ok: true, status: 200 };
    },
  };
  vm.runInNewContext(renderServiceWorker({ publicKey }), sandbox);

  return {
    state,
    /** Sends an event and waits for everything the script handed to waitUntil(). */
    async dispatch(type, properties = {}) {
      const pending = [];
      listeners.get(type)({ ...properties, waitUntil: (promise) => pending.push(promise) });
      await Promise.all(pending);
    },
    /** Sends a push event with a JSON message, a text, or without data. */
    push(message) {
      if (message === undefined) {
        return this.dispatch("push", { data: null });
      }
      return this.dispatch("push", { data: pushData(typeof message === "string" ? message : JSON.stringify(message)) });
    },
  };
}

module.exports = {
  startServiceWorker,
};
