"use strict";

// Static files of the subscription web app served by the subscribe node.
// All paths are relative, so the app works below any httpNodeRoot and path.

const TEXTS = Object.freeze({
  de: Object.freeze({
    enable: "Benachrichtigungen aktivieren",
    disable: "Benachrichtigungen deaktivieren",
    deviceName: "Gerätename (optional)",
    enabled: "Dieses Gerät erhält Benachrichtigungen.",
    disabled: "Dieses Gerät erhält keine Benachrichtigungen.",
    denied: "Benachrichtigungen sind für diese Seite blockiert. Bitte in den Einstellungen des Browsers erlauben.",
    unsupported: "Dieser Browser unterstützt keine Web-Push-Benachrichtigungen.",
    insecure: "Web Push funktioniert nur über HTTPS (oder localhost).",
    ios: "Auf iPhone und iPad: Diese Seite über „Teilen“ → „Zum Home-Bildschirm“ hinzufügen und von dort öffnen (ab iOS 16.4).",
    failed: "Das hat nicht geklappt:",
  }),
  en: Object.freeze({
    enable: "Enable notifications",
    disable: "Disable notifications",
    deviceName: "Device name (optional)",
    enabled: "This device receives notifications.",
    disabled: "This device does not receive notifications.",
    denied: "Notifications are blocked for this page. Allow them in the browser settings.",
    unsupported: "This browser does not support Web Push notifications.",
    insecure: "Web Push only works over HTTPS (or localhost).",
    ios: "On iPhone and iPad: add this page with Share → Add to Home Screen and open it from there (iOS 16.4 or later).",
    failed: "That did not work:",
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

function renderIndexHtml({ title, language, publicKey }) {
  const lang = TEXTS[language] ? language : "en";
  const texts = textsFor(lang);
  const config = { publicKey, texts };

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#8f0000">
<title>${escapeHtml(title)}</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg" type="image/svg+xml">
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

  function show(subscribed) {
    statusEl.textContent = subscribed ? t.enabled : t.disabled;
    enableBtn.hidden = subscribed;
    nameLabel.hidden = subscribed;
    disableBtn.hidden = !subscribed;
  }

  function fail(error) {
    hintEl.textContent = t.failed + " " + (error && error.message ? error.message : String(error));
  }

  function keyToBytes(base64url) {
    const padded = (base64url + "===".slice((base64url.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(padded);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function post(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    if (!response.ok) {
      let message = "HTTP " + response.status;
      try { message = (await response.json()).error || message; } catch (e) { /* keep status */ }
      throw new Error(message);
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

  async function init() {
    registration = await navigator.serviceWorker.register("sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (Notification.permission === "denied") {
      statusEl.textContent = t.denied;
      return;
    }
    if (subscription) {
      // Refresh the server copy, e.g. after the store file was reset.
      await post("subscribe", { subscription: subscription.toJSON(), appUrl: location.href });
    }
    show(Boolean(subscription));
  }

  enableBtn.addEventListener("click", async () => {
    hintEl.textContent = "";
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        statusEl.textContent = t.denied;
        return;
      }
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyToBytes(config.publicKey),
      });
      await post("subscribe", {
        subscription: subscription.toJSON(),
        name: nameInput.value,
        appUrl: location.href,
      });
      show(true);
    } catch (error) {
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
  if (n.app_badge !== undefined && "setAppBadge" in self.navigator) {
    const badge = Number(n.app_badge);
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
    short_name: title.slice(0, 12),
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#8f0000",
    icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  }, null, 2);
}

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" rx="12" fill="#8f0000"/>
<path d="M32 12a4 4 0 0 0-4 4v1.5C21 19.3 17 25.4 17 32v9l-4 5v2h38v-2l-4-5v-9c0-6.6-4-12.7-11-14.5V16a4 4 0 0 0-4-4zm-6 38a6 6 0 0 0 12 0z" fill="#fff"/>
</svg>
`;

module.exports = {
  APP_JS,
  ICON_SVG,
  TEXTS,
  escapeHtml,
  renderIndexHtml,
  renderManifest,
  renderServiceWorker,
};
