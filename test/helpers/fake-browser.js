"use strict";

const vm = require("node:vm");

const { APP_JS, renderIndexHtml } = require("../../lib/client-assets");
const { createSubscription } = require("./fixtures");

// Runs the page script of the subscribe app against the real page markup,
// with stand-ins for the few browser objects it uses. This is no browser:
// it checks what the script shows and sends, not how the page looks.

function createElement(hidden = false, gesture = {}) {
  const listeners = new Map();
  // What a handler started without waiting for it, such as a click from the keyboard.
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    hidden,
    disabled: false,
    textContent: "",
    value: "",
    placeholder: "",
    focused: false,
    children: [],
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    focus() {
      this.focused = true;
    },
    /** Triggers the click handler and waits until it has finished. */
    async click() {
      gesture.active = true;
      try {
        await listeners.get("click")();
      } finally {
        gesture.active = false;
      }
    },
    /** Puts a text into the field the way typing does, with its input event. */
    async type(text) {
      this.value = text;
      await listeners.get("input")?.({ type: "input" });
    },
    /** The keyboard moves on to another element. */
    async blur() {
      await listeners.get("blur")?.({ type: "blur" });
    },
    /** Presses a key in the field. */
    async press(key) {
      await listeners.get("keydown")?.({ type: "keydown", key });
      await settle();
    },
  };
}

/** Finds every element with an id in the page and whether it starts hidden. */
function parseElements(html, gesture) {
  const elements = new Map();
  for (const [, before, id, after] of html.matchAll(/<[a-z0-9]+\b([^>]*)\bid="([^"]+)"([^>]*)>/g)) {
    const element = createElement(/(^|\s)hidden(\s|$)/.test(`${before} ${after}`), gesture);
    element.placeholder = after.match(/\bplaceholder="([^"]*)"/)?.[1] ?? "";
    elements.set(id, element);
  }
  const config = html.match(/<script id="web-push-config" type="application\/json">([\s\S]*?)<\/script>/);
  elements.get("web-push-config").textContent = config[1];
  return elements;
}

/** A VAPID public key the way a browser reports it for a subscription. */
function keyBuffer(publicKey) {
  return Uint8Array.from(Buffer.from(publicKey, "base64url")).buffer;
}

/**
 * A subscription as the browser holds it. `applicationServerKey` is what
 * `options` reports as the server key it was made with; without it the
 * subscription has no `options`, like in a browser that does not tell.
 */
function createBrowserSubscription({ applicationServerKey } = {}) {
  const { endpoint, keys } = createSubscription();
  const subscription = { endpoint, toJSON: () => ({ endpoint, expirationTime: null, keys }) };
  if (applicationServerKey !== undefined) {
    subscription.options = { userVisibleOnly: true, applicationServerKey };
  }
  return subscription;
}

/** What a page keeps between visits. */
function createStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
  };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * Loads the page. `respond(path, body)` plays the server and returns
 * `[status, body]` or throws like a failed fetch. `storage` is what an
 * earlier visit left behind; `null` stands for a browser without storage.
 * With `subscribeNeedsTap` the browser only subscribes during a click.
 * `navigator` is what the browser says about itself and its device.
 * No time passes on its own: `tick()` is one turn of the timer of the page,
 * and `comeBack()` opens the page again after it was in the background.
 */
async function openPage({
  page,
  subscription = null,
  permission = "default",
  grant = "granted",
  respond,
  storage = createStorage(),
  subscribeNeedsTap = false,
  navigator = {},
}) {
  const gesture = { active: false };
  const elements = parseElements(renderIndexHtml(page), gesture);
  const timers = [];
  const documentListeners = new Map();
  const document = {
    documentElement: { lang: page.language },
    visibilityState: "visible",
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => Object.assign(createElement(), { tag }),
    addEventListener: (type, listener) => documentListeners.set(type, listener),
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const state = { subscription: null, requests: [], permissionRequests: 0, subscribeCalls: 0, unsubscribed: [] };
  const hold = (browserSubscription) => {
    browserSubscription.unsubscribe = async () => {
      state.subscription = null;
      state.unsubscribed.push(browserSubscription.endpoint);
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
    subscribe: async (options) => {
      state.subscribeCalls += 1;
      if (subscribeNeedsTap && !gesture.active) {
        throw Object.assign(new Error("subscribing needs a user gesture"), { name: "NotAllowedError" });
      }
      // The key comes from the script's context, so it is copied byte by byte.
      const applicationServerKey = Uint8Array.from(options.applicationServerKey).buffer;
      return state.subscription || hold(createBrowserSubscription({ applicationServerKey }));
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
    URL,
    document,
    setInterval: (callback, ms) => timers.push({ callback, ms }),
    location: { href: "https://nodered.example/push/", pathname: "/push/" },
    navigator: {
      userAgent: "test",
      platform: "test",
      maxTouchPoints: 0,
      serviceWorker: { register: async () => registration, ready: Promise.resolve(registration) },
      ...navigator,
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
  if (storage) {
    sandbox.localStorage = storage;
  }
  sandbox.window = {
    isSecureContext: true,
    PushManager: function PushManager() {},
    Notification,
    matchMedia: () => ({ matches: false }),
  };

  vm.runInNewContext(APP_JS, sandbox);
  // The script starts on its own; every stand-in settles within one turn.
  await settle();

  const element = (id) => elements.get(id);
  const changeVisibility = (visibilityState) => {
    document.visibilityState = visibilityState;
    documentListeners.get("visibilitychange")();
    return settle();
  };
  return {
    state,
    storage,
    element,
    timers,
    /** Waits for what the page does without a click, such as loading its messages. */
    settle,
    tick() {
      timers.forEach(({ callback }) => callback());
      return settle();
    },
    leave: () => changeVisibility("hidden"),
    comeBack: () => changeVisibility("visible"),
    /** The list of messages as it is drawn: `[heading, messages]` for each group, or null while it is hidden. */
    messages() {
      if (element("messages").hidden) {
        return null;
      }
      const [headings, lists] = ["h2", "ul"].map((tag) => element("message-list").children.filter((child) => child.tag === tag));
      return headings.map((heading, index) => [heading.textContent, lists[index].children.map((item) => {
        const [box] = item.children;
        const [head, body] = box.children;
        const [title, time] = head.children;
        return { title: title.textContent, body: body?.textContent, time: time.textContent, href: box.href, isNew: item.className === "message new" };
      })]);
    },
    /** What belongs to deleting the message with this title: `button` and `failed`, the text about a failure. */
    deletion(title) {
      const items = element("message-list").children.filter((child) => child.tag === "ul").flatMap((list) => list.children);
      const [, button, failed] = items.find((item) => item.children[0].children[0].children[0].textContent === title).children;
      return { button, failed };
    },
    /** A finger comes down on an element, or on the page itself. */
    touch: (target = document) => documentListeners.get("pointerdown")({ target }),
    /** What surrounds the list: its note, the sentence about the page, and the settings with their heading. */
    frame: () => ({
      note: element("messages-note").textContent,
      intro: !element("intro").hidden,
      settingsTitle: !element("settings-title").hidden,
      settingsOpen: element("settings").open !== false,
    }),
    /** What a person sees: texts and which controls are shown. */
    view: () => ({
      status: element("status").textContent,
      hint: element("hint").textContent,
      enable: !element("enable").hidden,
      disable: !element("disable").hidden,
      test: !element("test").hidden,
      name: !element("name-label").hidden,
      saveName: !element("save-name").hidden,
      code: !element("code-label").hidden,
    }),
  };
}

module.exports = {
  createBrowserSubscription,
  createStorage,
  keyBuffer,
  openPage,
};
