"use strict";

const vm = require("node:vm");

const { APP_JS, renderIndexHtml } = require("../../lib/client-assets");
const { createSubscription } = require("./fixtures");

// Runs the page script of the subscribe app against the real page markup,
// with stand-ins for the few browser objects it uses. This is no browser:
// it checks what the script shows and sends, not how the page looks.

function createElement(hidden) {
  const listeners = new Map();
  return {
    hidden,
    textContent: "",
    value: "",
    focused: false,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    focus() {
      this.focused = true;
    },
    /** Triggers the click handler and waits until it has finished. */
    async click() {
      await listeners.get("click")();
    },
  };
}

/** Finds every element with an id in the page and whether it starts hidden. */
function parseElements(html) {
  const elements = new Map();
  for (const [, before, id, after] of html.matchAll(/<[a-z0-9]+\b([^>]*)\bid="([^"]+)"([^>]*)>/g)) {
    elements.set(id, createElement(/(^|\s)hidden(\s|$)/.test(`${before} ${after}`)));
  }
  const config = html.match(/<script id="web-push-config" type="application\/json">([\s\S]*?)<\/script>/);
  elements.get("web-push-config").textContent = config[1];
  return elements;
}

function createBrowserSubscription() {
  const { endpoint, keys } = createSubscription();
  return { endpoint, toJSON: () => ({ endpoint, expirationTime: null, keys }) };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * Loads the page. `respond(path, body)` plays the server and returns
 * `[status, body]` or throws like a failed fetch.
 */
async function openPage({ page, subscription = null, permission = "default", grant = "granted", respond }) {
  const elements = parseElements(renderIndexHtml(page));
  const state = { subscription: null, requests: [], permissionRequests: 0, subscribeCalls: 0 };
  const hold = (browserSubscription) => {
    browserSubscription.unsubscribe = async () => {
      state.subscription = null;
      return true;
    };
    state.subscription = browserSubscription;
    return browserSubscription;
  };
  if (subscription) {
    hold(subscription);
  }

  const pushManager = {
    getSubscription: async () => state.subscription,
    subscribe: async () => {
      state.subscribeCalls += 1;
      return state.subscription || hold(createBrowserSubscription());
    },
  };
  const registration = { pushManager };
  const Notification = {
    permission,
    requestPermission: async () => {
      state.permissionRequests += 1;
      Notification.permission = grant;
      return grant;
    },
  };

  const sandbox = {
    atob,
    document: { getElementById: (id) => elements.get(id) || null },
    location: { href: "https://nodered.example/push/" },
    navigator: {
      userAgent: "test",
      platform: "test",
      maxTouchPoints: 0,
      serviceWorker: { register: async () => registration, ready: Promise.resolve(registration) },
    },
    Notification,
    fetch: async (path, options) => {
      const body = JSON.parse(options.body);
      // Copied, because objects from the script's context have their own prototypes.
      state.requests.push({ path, body, headers: { ...options.headers } });
      const [status, answer] = await respond(path, body);
      return jsonResponse(status, answer);
    },
  };
  sandbox.window = {
    isSecureContext: true,
    PushManager: function PushManager() {},
    Notification,
    matchMedia: () => ({ matches: false }),
  };

  vm.runInNewContext(APP_JS, sandbox);
  // The script starts on its own; every stand-in settles within one turn.
  await new Promise((resolve) => setImmediate(resolve));

  const element = (id) => elements.get(id);
  return {
    state,
    element,
    /** What a person sees: texts and which controls are shown. */
    view: () => ({
      status: element("status").textContent,
      hint: element("hint").textContent,
      enable: !element("enable").hidden,
      disable: !element("disable").hidden,
      name: !element("name-label").hidden,
      code: !element("code-label").hidden,
    }),
  };
}

module.exports = {
  createBrowserSubscription,
  openPage,
};
