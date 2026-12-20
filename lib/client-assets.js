"use strict";

// Static files of the subscription web app served by the subscribe node.
// All paths are relative, so the app works below any httpNodeRoot and path.

const fs = require("node:fs");
const path = require("node:path");

// The icon is drawn in icons/icon.svg, and scripts/render-icons.js makes the
// PNG files from it. They are read once, when Node-RED loads the package.
const readIcon = (file, encoding) => fs.readFileSync(path.join(__dirname, "icons", file), encoding);

const ICON_SVG = readIcon("icon.svg", "utf8");

// What the manifest offers to home screens. A "maskable" icon fills the whole
// square, because the home screen cuts its own shape out of it. The others
// are shown as they are and have rounded corners of their own.
const MANIFEST_ICONS = Object.freeze([
  Object.freeze({ src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }),
  Object.freeze({ src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }),
  Object.freeze({ src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }),
]);

/** The PNG files that are served next to the page, by file name. */
const PNG_ICONS = Object.freeze(Object.fromEntries(MANIFEST_ICONS.map(({ src }) => [src, readIcon(src)])));

// iOS prefers the icon that the page names to the icons of the manifest, and
// it fetches icons without cookies or HTTP authentication. Behind httpNodeAuth
// or a login proxy that request is refused, and the home screen shows a letter
// instead. So this icon is part of the page, as a data URL, and needs no
// request at all.
const APPLE_TOUCH_ICON = readIcon("apple-touch-icon.png");
const APPLE_TOUCH_ICON_URL = `data:image/png;base64,${APPLE_TOUCH_ICON.toString("base64")}`;

const TEXTS = Object.freeze({
  de: Object.freeze({
    enable: "Benachrichtigungen aktivieren",
    disable: "Benachrichtigungen deaktivieren",
    deviceName: "Gerätename (optional)",
    code: "Anmeldecode",
    codeMissing: "Bitte den Anmeldecode eingeben.",
    enabled: "Dieses Gerät erhält Benachrichtigungen.",
    disabled: "Dieses Gerät erhält keine Benachrichtigungen.",
    blocked: "Dieses Gerät wurde gesperrt und erhält keine Benachrichtigungen.",
    renew: "Die Anmeldung dieses Geräts muss erneuert werden. Bitte „Benachrichtigungen aktivieren“ antippen.",
    denied: "Benachrichtigungen sind für diese Seite blockiert. Bitte in den Einstellungen des Browsers erlauben.",
    unsupported: "Dieser Browser unterstützt keine Web-Push-Benachrichtigungen.",
    insecure: "Web Push funktioniert nur über HTTPS (oder localhost).",
    ios: "Auf iPhone und iPad: Diese Seite über „Teilen“ → „Zum Home-Bildschirm“ hinzufügen und von dort öffnen (ab iOS 16.4).",
    failed: "Das hat nicht geklappt:",
    reasons: Object.freeze({
      "code-required": "Dieses Gerät ist am Server nicht angemeldet. Bitte den Anmeldecode eingeben, um es anzumelden.",
      "code-invalid": "Der Anmeldecode stimmt nicht.",
      "code-locked": "Zu viele falsche Anmeldecodes. Bitte später erneut versuchen.",
      "rate-limited": "Zu viele neue Anmeldungen. Bitte später erneut versuchen.",
    }),
  }),
  en: Object.freeze({
    enable: "Enable notifications",
    disable: "Disable notifications",
    deviceName: "Device name (optional)",
    code: "Registration code",
    codeMissing: "Please enter the registration code.",
    enabled: "This device receives notifications.",
    disabled: "This device does not receive notifications.",
    blocked: "This device has been blocked and does not receive notifications.",
    renew: "The registration of this device has to be renewed. Tap “Enable notifications”.",
    denied: "Notifications are blocked for this page. Allow them in the browser settings.",
    unsupported: "This browser does not support Web Push notifications.",
    insecure: "Web Push only works over HTTPS (or localhost).",
    ios: "On iPhone and iPad: add this page with Share → Add to Home Screen and open it from there (iOS 16.4 or later).",
    failed: "That did not work:",
    reasons: Object.freeze({
      "code-required": "This device is not registered with the server. Enter the registration code to register it.",
      "code-invalid": "The registration code is not correct.",
      "code-locked": "Too many wrong registration codes. Please try again later.",
      "rate-limited": "Too many new registrations. Please try again later.",
    }),
  }),
});

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function textsFor(language) {
  return TEXTS[language] || TEXTS.en;
}

// Browsers fetch a manifest without cookies or HTTP authentication unless the
// link says crossorigin="use-credentials". Without it the request is refused
// behind httpNodeAuth or a login proxy, and the page gets installed without
// its manifest.
function renderIndexHtml({ title, language, publicKey, codeRequired = false }) {
  const lang = TEXTS[language] ? language : "en";
  const texts = textsFor(lang);
  const config = { publicKey, texts, codeRequired: codeRequired === true };

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#8f0000">
<title>${escapeHtml(title)}</title>
<link rel="manifest" href="manifest.webmanifest" crossorigin="use-credentials">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" sizes="180x180" href="${APPLE_TOUCH_ICON_URL}">
<style>
  body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
  button { font-size: 1rem; padding: .6rem 1rem; border-radius: .4rem; border: 1px solid #8f0000; background: #8f0000; color: #fff; cursor: pointer; }
  button.secondary { background: #fff; color: #8f0000; }
  button[hidden], label[hidden] { display: none; }
  input { font-size: 1rem; padding: .4rem; width: 100%; box-sizing: border-box; margin: .2rem 0 1rem; }
  .hint { color: #555; font-size: .9rem; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p id="status" role="status"></p>
<label id="name-label" hidden>${escapeHtml(texts.deviceName)}<input id="name" maxlength="64" autocomplete="off"></label>
<label id="code-label" hidden>${escapeHtml(texts.code)}<input id="code" maxlength="128" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
<button id="enable" type="button" hidden>${escapeHtml(texts.enable)}</button>
<button id="disable" type="button" class="secondary" hidden>${escapeHtml(texts.disable)}</button>
<p id="hint" class="hint"></p>
<script id="web-push-config" type="application/json">${jsonForScript(config)}</script>
<script src="app.js"></script>
</body>
</html>
`;
}

const APP_JS = `"use strict";
(function () {
  const config = JSON.parse(document.getElementById("web-push-config").textContent);
  const t = config.texts;
  const statusEl = document.getElementById("status");
  const hintEl = document.getElementById("hint");
  const enableBtn = document.getElementById("enable");
  const disableBtn = document.getElementById("disable");
  const nameLabel = document.getElementById("name-label");
  const nameInput = document.getElementById("name");
  const codeLabel = document.getElementById("code-label");
  const codeInput = document.getElementById("code");
  let codeRequired = config.codeRequired === true;

  // The endpoint of a subscription that this page gave up because it
  // belonged to an older server key. The server finds the entry of this
  // device by it, so the device keeps its name and needs no code again. It
  // is kept across visits until the server has the new subscription.
  const REPLACES_KEY = "web-push-replaces:" + location.pathname;
  // Where the browser offers no storage, the endpoint is at least known
  // for as long as the page stays open.
  let replacedInMemory = "";
  function replacedEndpoint() {
    try {
      return localStorage.getItem(REPLACES_KEY) || replacedInMemory;
    } catch (e) {
      return replacedInMemory;
    }
  }
  function rememberReplaced(endpoint) {
    replacedInMemory = endpoint;
    try {
      if (endpoint) {
        localStorage.setItem(REPLACES_KEY, endpoint);
      } else {
        localStorage.removeItem(REPLACES_KEY);
      }
    } catch (e) { /* on a later visit the device may be asked for the code */ }
  }

  function show(subscribed) {
    // A device that only renews its subscription is known to the server:
    // it keeps its name and needs no code, so neither field is offered.
    const renewing = replacedEndpoint() !== "";
    statusEl.textContent = subscribed ? t.enabled : t.disabled;
    enableBtn.hidden = subscribed;
    nameLabel.hidden = subscribed || renewing;
    codeLabel.hidden = subscribed || !codeRequired || renewing;
    disableBtn.hidden = !subscribed;
  }

  function showBlocked() {
    statusEl.textContent = t.blocked;
    hintEl.textContent = "";
    enableBtn.hidden = true;
    disableBtn.hidden = true;
    nameLabel.hidden = true;
    codeLabel.hidden = true;
  }

  function fail(error) {
    const reason = error && error.reason;
    if (reason && Object.prototype.hasOwnProperty.call(t.reasons, reason)) {
      hintEl.textContent = t.reasons[reason];
      return;
    }
    hintEl.textContent = t.failed + " " + (error && error.message ? error.message : String(error));
  }

  function keyToBytes(base64url) {
    const padded = (base64url + "===".slice((base64url.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(padded);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  // True when the browser says that the subscription was made with another
  // server key than the current one. A key that cannot be read as the 65
  // bytes of such a key says nothing, and the subscription is left alone.
  function madeWithOtherKey(subscription) {
    const key = subscription.options && subscription.options.applicationServerKey;
    const wanted = keyToBytes(config.publicKey);
    if (!key || key.byteLength !== 65 || wanted.length !== 65) {
      return false;
    }
    const used = key.buffer ? new Uint8Array(key.buffer, key.byteOffset, key.byteLength) : new Uint8Array(key);
    for (let i = 0; i < wanted.length; i += 1) {
      if (used[i] !== wanted[i]) {
        return true;
      }
    }
    return false;
  }

  async function post(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const error = new Error("HTTP " + response.status);
      error.status = response.status;
      try {
        const answer = await response.json();
        if (answer && answer.error) { error.message = answer.error; }
        if (answer && typeof answer.reason === "string") { error.reason = answer.reason; }
      } catch (e) { /* keep status */ }
      throw error;
    }
  }

  const isIos = /iP(hone|ad|od)/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  if (!window.isSecureContext) {
    statusEl.textContent = t.insecure;
    return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    statusEl.textContent = isIos && !standalone ? t.ios : t.unsupported;
    return;
  }
  if (isIos && !standalone) {
    hintEl.textContent = t.ios;
  }

  let registration;

  function subscribeBrowser() {
    return registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyToBytes(config.publicKey),
    });
  }

  async function init() {
    registration = await navigator.serviceWorker.register("sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (Notification.permission === "denied") {
      statusEl.textContent = t.denied;
      return;
    }

    // A subscription belongs to the server key it was made with. Once that
    // key was replaced, the push service refuses every message for it. Such
    // a subscription is given up and made again with the current key.
    if (subscription && madeWithOtherKey(subscription)) {
      rememberReplaced(subscription.endpoint);
      await subscription.unsubscribe();
      subscription = null;
    }
    const replaces = replacedEndpoint();
    if (!subscription && replaces) {
      // With the permission already given, browsers subscribe without a tap.
      if (Notification.permission === "granted") {
        try {
          subscription = await subscribeBrowser();
        } catch (error) { /* the button below tries again */ }
      }
      if (!subscription) {
        show(false);
        hintEl.textContent = t.renew;
        return;
      }
    }

    if (subscription) {
      const body = { subscription: subscription.toJSON(), appUrl: location.href };
      if (replaces) {
        body.replaces = replaces;
      }
      try {
        // Refresh the server copy, e.g. after the store file was reset.
        await post("subscribe", body);
        rememberReplaced("");
      } catch (error) {
        // 4xx and 507 (store full) are answers about this device. Anything
        // else, such as a network error, says nothing about its state.
        if (!((error.status >= 400 && error.status < 500) || error.status === 507)) {
          throw error;
        }
        if (error.reason === "blocked") {
          // The server has the new subscription; it only sends nothing to it.
          rememberReplaced("");
          showBlocked();
          return;
        }
        // The server does not know this device (any more) and did not take
        // it back, for example because it now asks for the registration code.
        if (error.reason === "code-required") {
          codeRequired = true;
          rememberReplaced("");
        }
        show(false);
        fail(error);
        return;
      }
    }
    show(Boolean(subscription));
  }

  enableBtn.addEventListener("click", async () => {
    hintEl.textContent = "";
    const code = codeInput.value.trim();
    const replaces = replacedEndpoint();
    if (codeRequired && !code && !replaces) {
      hintEl.textContent = t.codeMissing;
      codeInput.focus();
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        statusEl.textContent = t.denied;
        return;
      }
      const subscription = await subscribeBrowser();
      const body = { subscription: subscription.toJSON(), name: nameInput.value, appUrl: location.href };
      if (code) {
        body.code = code;
      }
      if (replaces) {
        body.replaces = replaces;
      }
      await post("subscribe", body);
      rememberReplaced("");
      codeInput.value = "";
      show(true);
    } catch (error) {
      if (error.reason === "blocked") {
        rememberReplaced("");
        showBlocked();
        return;
      }
      if (error.reason === "code-required") {
        // The server does not know the entry to replace either: the device
        // counts as new and needs the code.
        rememberReplaced("");
        codeRequired = true;
        show(false);
      }
      fail(error);
    }
  });

  disableBtn.addEventListener("click", async () => {
    hintEl.textContent = "";
    try {
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await post("unsubscribe", { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      rememberReplaced("");
      show(false);
    } catch (error) {
      fail(error);
    }
  });

  init().catch(fail);
})();
`;

function renderServiceWorker({ publicKey }) {
  return `"use strict";
// Service worker of the Node-RED web-push subscription app.
const APPLICATION_SERVER_KEY = ${jsonForScript(publicKey)};

function readMessage(event) {
  if (!event.data) {
    return {};
  }
  try {
    const message = event.data.json();
    return message && typeof message === "object" ? message : {};
  } catch (error) {
    return { notification: { title: event.data.text() } };
  }
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const message = readMessage(event);
  const n = message.notification || {};
  const options = {
    body: n.body,
    icon: n.icon,
    image: n.image,
    tag: n.tag,
    lang: n.lang,
    dir: n.dir,
    silent: n.silent,
    data: { navigate: n.navigate, data: n.data },
  };
  const tasks = [self.registration.showNotification(n.title || self.registration.scope, options)];
  // The badge count is sent next to "notification" and, for older Safari, inside it.
  const badgeValue = message.app_badge !== undefined ? message.app_badge : n.app_badge;
  if (badgeValue !== undefined && "setAppBadge" in self.navigator) {
    const badge = Number(badgeValue);
    tasks.push(badge > 0 ? self.navigator.setAppBadge(badge) : self.navigator.clearAppBadge());
  }
  event.waitUntil(Promise.all(tasks).catch(() => undefined));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.navigate) || self.registration.scope;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url === target && "focus" in client) {
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const oldEndpoint = event.oldSubscription && event.oldSubscription.endpoint;
    const subscription = event.newSubscription || await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(
        atob((APPLICATION_SERVER_KEY + "===".slice((APPLICATION_SERVER_KEY.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/")),
        (c) => c.charCodeAt(0),
      ),
    });
    await fetch(new URL("subscribe", self.registration.scope), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: subscription.toJSON(), replaces: oldEndpoint, appUrl: self.registration.scope }),
      credentials: "same-origin",
    });
  })());
});
`;
}

function renderManifest({ title }) {
  return JSON.stringify({
    name: title,
    // iOS suggests "short_name" when the page is added to the home screen and
    // takes it as it is. A title cut to a fixed length would be suggested
    // cut, so the device gets the full title and shortens it itself where
    // space is tight.
    short_name: title,
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#8f0000",
    icons: MANIFEST_ICONS,
  }, null, 2);
}

module.exports = {
  APPLE_TOUCH_ICON,
  APP_JS,
  ICON_SVG,
  MANIFEST_ICONS,
  PNG_ICONS,
  TEXTS,
  escapeHtml,
  renderIndexHtml,
  renderManifest,
  renderServiceWorker,
};
