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
    intro: "Hier lässt sich einstellen, ob dieses Gerät Benachrichtigungen von „{title}“ erhält.",
    enable: "Benachrichtigungen aktivieren",
    disable: "Benachrichtigungen deaktivieren",
    test: "Testnachricht senden",
    testSent: "Die Testnachricht wurde gesendet und sollte gleich erscheinen.",
    testBody: "Testnachricht",
    deviceName: "Gerätename",
    nameExample: "z. B. Tablet Küche",
    nameExampleOwner: "z. B. {device} Anna",
    nameMissing: "Bitte einen Namen für dieses Gerät eingeben.",
    saveName: "Namen speichern",
    nameSaved: "Der Name wurde gespeichert.",
    code: "Anmeldecode",
    codeMissing: "Bitte den Anmeldecode eingeben.",
    enabled: "Dieses Gerät erhält Benachrichtigungen.",
    disabled: "Dieses Gerät erhält keine Benachrichtigungen.",
    messages: "Nachrichten",
    noMessages: "Keine Nachrichten.",
    messagesFailed: "Die Nachrichten konnten nicht geladen werden.",
    deleteMessage: "Nachricht löschen",
    deleteNow: "Löschen",
    deleteFailed: "Die Nachricht konnte nicht gelöscht werden.",
    back: "Zurück",
    openInBrowser: "Im Browser öffnen",
    newMessages: "Neu seit dem letzten Öffnen",
    today: "Heute",
    yesterday: "Gestern",
    settings: "Einstellungen",
    notTold: "Der Server weiß das noch nicht. Er erfährt es, sobald diese Seite wieder geöffnet wird.",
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
      "not-registered": "Dieses Gerät ist am Server nicht angemeldet.",
      expired: "Der Push-Dienst kennt die Anmeldung dieses Geräts nicht mehr. Bitte die Benachrichtigungen erneut aktivieren.",
      "too-many-requests": "Zu viele Anfragen in kurzer Zeit. Bitte später erneut versuchen.",
      "unknown-push-service": "Der Push-Dienst dieses Browsers ist am Server nicht zugelassen.",
    }),
  }),
  en: Object.freeze({
    intro: "Here you choose whether this device receives notifications from “{title}”.",
    enable: "Enable notifications",
    disable: "Disable notifications",
    test: "Send test notification",
    testSent: "The test notification was sent and should appear in a moment.",
    testBody: "Test notification",
    deviceName: "Device name",
    nameExample: "e.g. Kitchen tablet",
    nameExampleOwner: "e.g. Anna’s {device}",
    nameMissing: "Please enter a name for this device.",
    saveName: "Save name",
    nameSaved: "The name was saved.",
    code: "Registration code",
    codeMissing: "Please enter the registration code.",
    enabled: "This device receives notifications.",
    disabled: "This device does not receive notifications.",
    messages: "Messages",
    noMessages: "No messages.",
    messagesFailed: "The messages could not be loaded.",
    deleteMessage: "Delete message",
    deleteNow: "Delete",
    deleteFailed: "The message could not be deleted.",
    back: "Back",
    openInBrowser: "Open in browser",
    newMessages: "New since you last looked",
    today: "Today",
    yesterday: "Yesterday",
    settings: "Settings",
    notTold: "The server does not know this yet. It will learn of it as soon as this page is opened again.",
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
      "not-registered": "This device is not registered with the server.",
      expired: "The push service no longer knows the registration of this device. Enable notifications again.",
      "too-many-requests": "Too many requests in a short time. Please try again later.",
      "unknown-push-service": "The server does not accept the push service of this browser.",
    }),
  }),
});

// The language of every browser that asks for none of the others.
const DEFAULT_LANGUAGE = "en";
// More than any browser sends. What follows is not read.
const MAX_ACCEPT_LANGUAGE_LENGTH = 1000;

function isLanguage(language) {
  return typeof language === "string" && Object.hasOwn(TEXTS, language);
}

/**
 * The language of the page for a browser that sent this Accept-Language
 * header: the one it likes best among those the page has, by the weights of
 * the header and then by its order. "de-AT" asks for "de".
 */
function pickLanguage(header) {
  if (typeof header !== "string") {
    return DEFAULT_LANGUAGE;
  }
  const wanted = [];
  header.slice(0, MAX_ACCEPT_LANGUAGE_LENGTH).split(",").forEach((part, index) => {
    const [tag, ...parameters] = part.split(";");
    let weight = 1;
    for (const parameter of parameters) {
      const match = /^\s*q\s*=(.*)$/i.exec(parameter);
      if (match) {
        // Anything but digits and a point is no weight at all.
        const value = match[1].trim();
        weight = /^[0-9.]+$/.test(value) ? Number(value) : Number.NaN;
      }
    }
    const language = tag.trim().toLowerCase().split("-")[0];
    // A weight of 0 says "not this one"; a weight that is no number fails both comparisons.
    if (language !== "" && weight > 0 && weight <= 1) {
      wanted.push({ language, weight, index });
    }
  });
  wanted.sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const { language } of wanted) {
    if (language === "*") {
      return DEFAULT_LANGUAGE;
    }
    if (isLanguage(language)) {
      return language;
    }
  }
  return DEFAULT_LANGUAGE;
}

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
  return TEXTS[isLanguage(language) ? language : DEFAULT_LANGUAGE];
}

// Browsers fetch a manifest without cookies or HTTP authentication unless the
// link says crossorigin="use-credentials". Without it the request is refused
// behind httpNodeAuth or a login proxy, and the page gets installed without
// its manifest.
//
// The colours follow the device: "color-scheme" lets the browser draw its own
// parts (scroll bars, the page before the style is read) to match, and the
// values below were chosen so that text and buttons keep their contrast in
// both schemes.
//
// With "history" a subscribed device sees its last messages first, and what
// it can set is folded away below them. Without it the page is about the
// settings alone, and they are always open.
function renderIndexHtml({ title, language, publicKey, codeRequired = false, history = false }) {
  const lang = isLanguage(language) ? language : DEFAULT_LANGUAGE;
  const texts = textsFor(lang);
  const config = { publicKey, texts, codeRequired: codeRequired === true, history: history === true };
  // A function, so that a title with "$&" in it is not read as a pattern.
  const intro = texts.intro.replace("{title}", () => title);

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#8f0000">
<title>${escapeHtml(title)}</title>
<link rel="manifest" href="manifest.webmanifest" crossorigin="use-credentials">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" sizes="180x180" href="${APPLE_TOUCH_ICON_URL}">
<style>
  :root { color-scheme: light dark; --page: #fff; --text: #1c1c1e; --muted: #555; --accent: #8f0000; --on-accent: #fff; --quiet: #8f0000; --field: #fff; --field-border: #767676; --card: #f2f2f5; --line: #d1d1d6; --on: #1b7a34; --paper: #fff; }
  @media (prefers-color-scheme: dark) {
    :root { --page: #1c1c1e; --text: #f2f2f7; --muted: #aeaeb2; --accent: #c62828; --on-accent: #fff; --quiet: #ff8a80; --field: #2c2c2e; --field-border: #8e8e93; --card: #2c2c2e; --line: #48484a; --on: #30d158; --paper: #fff; }
  }
  body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; background: var(--page); color: var(--text); }
  button { font-size: 1rem; padding: .6rem 1rem; margin: 0 .5rem .5rem 0; border-radius: .4rem; border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); cursor: pointer; }
  button.secondary { background: transparent; border-color: var(--quiet); color: var(--quiet); }
  button:disabled { opacity: .6; cursor: default; }
  button[hidden], label[hidden] { display: none; }
  input { font-size: 1rem; padding: .4rem; width: 100%; box-sizing: border-box; margin: .2rem 0 1rem; border: 1px solid var(--field-border); border-radius: .3rem; background: var(--field); color: var(--text); }
  input::placeholder { color: var(--muted); opacity: 1; }
  #status { font-weight: 600; }
  #status.on::before { content: ""; display: inline-block; width: .6em; height: .6em; margin-right: .5em; border-radius: 50%; background: var(--on); }
  #messages h2 { font-size: .9rem; font-weight: 600; color: var(--muted); margin: 1.2rem 0 .5rem; }
  #messages ul { list-style: none; margin: 0; padding: 0; }
  .message { position: relative; isolation: isolate; overflow: hidden; margin: 0 0 .5rem; border-left: .25rem solid transparent; border-radius: .6rem; background: var(--card); }
  .message.new { border-left-color: var(--quiet); }
  .message-card { position: relative; z-index: 1; background: var(--card); box-shadow: 0 1px var(--card), 0 -1px var(--card); touch-action: pan-y pinch-zoom; }
  .message-content { display: block; padding: .6rem 2.75rem .6rem .9rem; color: inherit; text-decoration: none; }
  .message-head { display: flex; justify-content: space-between; align-items: baseline; gap: .8rem; }
  .message-head time { color: var(--muted); font-size: .9rem; white-space: nowrap; }
  a.message-content time::after { content: " \\203a"; }
  .message-title { font-weight: 600; }
  .message-title, .message-body { overflow-wrap: anywhere; }
  .message-body { white-space: pre-line; }
  .message .hint { margin: 0; padding: 0 .9rem .6rem; }
  .delete { position: absolute; z-index: 2; top: 0; right: 0; min-width: 2.75rem; height: 2.75rem; margin: 0; padding: 0; border: 0; border-radius: 0; background: transparent; color: var(--muted); font-size: 1.3rem; touch-action: manipulation; }
  .delete.asking { z-index: 0; width: 100%; height: 100%; padding: 0 1.1rem; background: var(--accent); color: var(--on-accent); font-size: 1rem; text-align: right; }
  .delete.far { padding-left: calc(50% + 1.1rem); text-align: left; }
  @media (pointer: coarse) {
    .message-content { padding-right: .9rem; }
    .delete:not(.asking):not(:focus-visible) { min-width: 0; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  }
  @media (prefers-reduced-motion: no-preference) {
    .message-card:not(.swiping) { transition: transform .2s ease-out; }
  }
  body.viewing { overflow: hidden; }
  body.viewing > :not(#viewer) { visibility: hidden; }
  #viewer { position: fixed; inset: 0; display: flex; flex-direction: column; background: var(--page); }
  #viewer[hidden] { display: none; }
  .viewer-bar { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; padding: 0 .4rem; border-bottom: 1px solid var(--line); background: var(--card); }
  .viewer-bar button, .viewer-bar a { min-height: 2.75rem; margin: 0; padding: 0 .5rem; border: 0; background: transparent; color: var(--quiet); font: inherit; line-height: 2.75rem; text-decoration: none; white-space: nowrap; }
  .viewer-bar button { font-weight: 600; }
  .viewer-bar a { font-size: .9rem; }
  #viewer iframe { flex: 1; width: 100%; min-height: 0; border: 0; background: var(--paper); }
  #settings { margin: 1.2rem 0; }
  #settings summary { margin-bottom: 1rem; padding-top: .8rem; border-top: 1px solid var(--line); color: var(--quiet); font-weight: 600; cursor: pointer; }
  .hint { color: var(--muted); font-size: .9rem; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p id="intro">${escapeHtml(intro)}</p>
<p id="status" role="status"></p>
<section id="messages" aria-label="${escapeHtml(texts.messages)}" hidden>
<div id="message-list"></div>
<p id="messages-note" class="hint"></p>
</section>
<details id="settings" open>
<summary id="settings-title" hidden>${escapeHtml(texts.settings)}</summary>
<label id="name-label" hidden>${escapeHtml(texts.deviceName)}<input id="name" maxlength="64" autocomplete="off" aria-required="true" placeholder="${escapeHtml(texts.nameExample)}"></label>
<label id="code-label" hidden>${escapeHtml(texts.code)}<input id="code" maxlength="128" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
<button id="save-name" type="button" class="secondary" hidden>${escapeHtml(texts.saveName)}</button>
<button id="enable" type="button" hidden>${escapeHtml(texts.enable)}</button>
<button id="test" type="button" hidden>${escapeHtml(texts.test)}</button>
<button id="disable" type="button" class="secondary" hidden>${escapeHtml(texts.disable)}</button>
</details>
<p id="hint" class="hint"></p>
<section id="viewer" hidden>
<div class="viewer-bar">
<button id="viewer-back" type="button">‹ ${escapeHtml(texts.back)}</button>
<a id="viewer-browser" href="">${escapeHtml(texts.openInBrowser)}</a>
</div>
</section>
<script id="web-push-config" type="application/json">${jsonForScript(config)}</script>
<script src="app.js"></script>
</body>
</html>
`;
}

// How often an open page asks for new messages.
const MESSAGES_RELOAD_MS = 15_000;

const APP_JS = `"use strict";
(function () {
  const config = JSON.parse(document.getElementById("web-push-config").textContent);
  const t = config.texts;
  const statusEl = document.getElementById("status");
  const hintEl = document.getElementById("hint");
  const introEl = document.getElementById("intro");
  const messagesEl = document.getElementById("messages");
  const messageListEl = document.getElementById("message-list");
  const messagesNoteEl = document.getElementById("messages-note");
  const settingsEl = document.getElementById("settings");
  const settingsTitleEl = document.getElementById("settings-title");
  const viewerEl = document.getElementById("viewer");
  const viewerBackBtn = document.getElementById("viewer-back");
  const viewerBrowserLink = document.getElementById("viewer-browser");
  const enableBtn = document.getElementById("enable");
  const disableBtn = document.getElementById("disable");
  const testBtn = document.getElementById("test");
  const saveNameBtn = document.getElementById("save-name");
  const nameLabel = document.getElementById("name-label");
  const nameInput = document.getElementById("name");
  const codeLabel = document.getElementById("code-label");
  const codeInput = document.getElementById("code");
  let codeRequired = config.codeRequired === true;
  // The name under which the server lists this device, "" when it has none.
  let storedName = "";
  // The model of this device, as a name to start with. "" where the browser
  // does not tell it.
  let suggestedName = "";

  // A text that is kept across visits. Where the browser offers no storage,
  // it is at least known for as long as the page stays open.
  function remembered(name) {
    const key = name + ":" + location.pathname;
    let inMemory = "";
    return {
      get() {
        try {
          return localStorage.getItem(key) || inMemory;
        } catch (e) {
          return inMemory;
        }
      },
      set(text) {
        inMemory = text;
        try {
          if (text) {
            localStorage.setItem(key, text);
          } else {
            localStorage.removeItem(key);
          }
        } catch (e) { /* a later visit does not know of it */ }
      },
    };
  }
  // The endpoint of a subscription that this page gave up because it belonged
  // to an older server key, until the server has the new one. The server finds
  // the entry of this device by it, so the device keeps its name and needs no
  // code again.
  const replaced = remembered("web-push-replaces");
  // The endpoint of a subscription that was given up here for good, while the
  // server could not be told. Should this be lost, the server learns it from the
  // push service with the next notification.
  const left = remembered("web-push-left");
  // The ids of the messages that were in the list when it was last shown,
  // each behind a comma. Once there was a list, this is never empty.
  const seen = remembered("web-push-seen");

  // Node-RED sends a number for the icon of the app along with each message:
  // how many of them were not seen in the list yet. The page takes it away. A
  // browser that shows no such number has no function for it.
  function clearBadge() {
    if ("clearAppBadge" in navigator) {
      navigator.clearAppBadge().catch(() => undefined);
    }
  }
  if (!config.history && seen.get()) {
    // There was a list on an earlier visit, and nothing else would do it now.
    seen.set("");
    clearBadge();
  }

  // The name in an answer of the server about this device.
  function nameOf(answer) {
    return answer && typeof answer.name === "string" ? answer.name : "";
  }

  // Saving is offered once the field says something else than the server has.
  function showSaveName() {
    saveNameBtn.hidden = disableBtn.hidden || nameInput.value.trim() === storedName;
  }

  // Whether the page is about the messages of this device, with its settings
  // folded away below them, or about the settings alone.
  function showList(subscribed) {
    const listing = subscribed && config.history;
    statusEl.className = subscribed ? "on" : "";
    introEl.hidden = listing;
    messagesEl.hidden = !listing;
    settingsTitleEl.hidden = !listing;
    if (!listing) {
      settingsEl.open = true;
    }
  }

  function show(subscribed) {
    // A device that only renews its subscription is known to the server:
    // it keeps its name and needs no code, so neither field is offered.
    const renewing = replaced.get() !== "";
    statusEl.textContent = subscribed ? t.enabled : t.disabled;
    enableBtn.hidden = subscribed;
    nameLabel.hidden = !subscribed && renewing;
    codeLabel.hidden = subscribed || !codeRequired || renewing;
    testBtn.hidden = !subscribed;
    disableBtn.hidden = !subscribed;
    showList(subscribed);
    if (subscribed) {
      // A subscribed device sees the name the server has for it and can
      // change it there.
      nameInput.value = storedName;
    } else {
      // What the field holds stays, as the name for the next registration.
      storedName = "";
    }
    if (!nameInput.value.trim()) {
      nameInput.value = suggestedName;
    }
    if (subscribed && !storedName) {
      // It registered before a name was needed, or lost its name since.
      hintEl.textContent = t.nameMissing;
    }
    showSaveName();
  }

  // Every device needs a name, or nobody can tell the entries of the device
  // list apart. Says so and returns true where the field has none.
  function nameIsMissing() {
    if (nameInput.value.trim()) {
      return false;
    }
    hintEl.textContent = t.nameMissing;
    nameInput.focus();
    return true;
  }

  function showBlocked() {
    statusEl.textContent = t.blocked;
    hintEl.textContent = "";
    enableBtn.hidden = true;
    disableBtn.hidden = true;
    testBtn.hidden = true;
    saveNameBtn.hidden = true;
    nameLabel.hidden = true;
    codeLabel.hidden = true;
    showList(false);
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

  // Sends JSON to the server and returns its answer. A refusal is thrown as
  // an error with the status, the message and the reason of the server.
  async function post(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch (e) { /* the status says enough */ }
    if (!response.ok) {
      const error = new Error(answer && answer.error ? answer.error : "HTTP " + response.status);
      error.status = response.status;
      if (answer && typeof answer.reason === "string") { error.reason = answer.reason; }
      throw error;
    }
    return answer || {};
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
  if (isIos) {
    // These browsers tell no model, and "iPhone" alone would not tell two of
    // them apart. The field stays empty and shows how a name could look.
    const kind = navigator.userAgent.includes("iPhone") ? "iPhone" : "iPad";
    nameInput.placeholder = t.nameExampleOwner.replace("{device}", kind);
  }

  // Browsers based on Chromium tell the model of an Android device, such as
  // "Pixel 7" or "SM-S911B". Firefox, Safari and computers tell none.
  async function deviceModel() {
    try {
      const { model } = await navigator.userAgentData.getHighEntropyValues(["model"]);
      return typeof model === "string" ? model.trim() : "";
    } catch (e) {
      return "";
    }
  }

  let registration;

  function subscribeBrowser() {
    return registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyToBytes(config.publicKey),
    });
  }

  // Tells the server about a subscription that was given up here. Whatever
  // goes wrong, a later call tries again. The subscription in use is never
  // taken from the server.
  async function tellLeft(inUse) {
    const endpoint = left.get();
    if (!endpoint) {
      return;
    }
    if (!inUse || inUse.endpoint !== endpoint) {
      try {
        const answer = await post("unsubscribe", { endpoint: endpoint });
        if (answer.ok !== true) {
          return; // a login page, for example, and not this server
        }
      } catch (e) {
        return;
      }
    }
    left.set("");
  }

  async function init() {
    suggestedName = await deviceModel();
    registration = await navigator.serviceWorker.register("sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    await tellLeft(subscription);
    if (Notification.permission === "denied") {
      statusEl.textContent = t.denied;
      return;
    }

    // A subscription belongs to the server key it was made with. Once that
    // key was replaced, the push service refuses every message for it. Such
    // a subscription is given up and made again with the current key.
    if (subscription && madeWithOtherKey(subscription)) {
      replaced.set(subscription.endpoint);
      await subscription.unsubscribe();
      subscription = null;
    }
    const replaces = replaced.get();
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
        storedName = nameOf(await post("subscribe", body));
        replaced.set("");
      } catch (error) {
        // 4xx and 507 (store full) are answers about this device. Anything
        // else, such as a network error, says nothing about its state.
        if (!((error.status >= 400 && error.status < 500) || error.status === 507)) {
          throw error;
        }
        if (error.reason === "blocked") {
          // The server has the new subscription; it only sends nothing to it.
          replaced.set("");
          showBlocked();
          return;
        }
        // The server does not know this device (any more) and did not take
        // it back, for example because it now asks for the registration code.
        if (error.reason === "code-required") {
          codeRequired = true;
          replaced.set("");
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
    const replaces = replaced.get();
    // The page does not ask a device that renews its subscription for a name.
    if (!replaces && nameIsMissing()) {
      return;
    }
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
      // An entry that this device has left may hold the last free place.
      await tellLeft(subscription);
      // A renewal says nothing about the name, so the server keeps the one it has.
      const name = replaces ? undefined : nameInput.value;
      const body = { subscription: subscription.toJSON(), name: name, appUrl: location.href };
      if (code) {
        body.code = code;
      }
      if (replaces) {
        body.replaces = replaces;
      }
      storedName = nameOf(await post("subscribe", body));
      replaced.set("");
      codeInput.value = "";
      show(true);
      loadMessages();
    } catch (error) {
      if (error.reason === "blocked") {
        replaced.set("");
        showBlocked();
        return;
      }
      if (error.reason === "code-required") {
        // The server does not know the entry to replace either: the device
        // counts as new and needs the code.
        replaced.set("");
        codeRequired = true;
        show(false);
      }
      fail(error);
    }
  });

  // What a refusal of the server means for this device.
  async function report(error) {
    if (error.reason === "blocked") {
      replaced.set("");
      showBlocked();
      return;
    }
    if (error.reason === "expired") {
      // The push service gave the subscription up, and the server removed
      // its entry. The browser would hand the same subscription out again,
      // so it is given up here as well: "enable" then makes a new one.
      try {
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
          await subscription.unsubscribe();
        }
      } catch (e) { /* "enable" shows what is wrong */ }
      show(false);
    }
    fail(error);
  }

  // Runs what a button stands for. Until that has finished, the button
  // does nothing more.
  async function run(button, task) {
    if (button.disabled) {
      return;
    }
    button.disabled = true;
    hintEl.textContent = "";
    try {
      await task();
    } catch (error) {
      await report(error);
    } finally {
      button.disabled = false;
    }
  }

  // Calls the server about the subscription of this device. Where the server
  // does not know the device (any more), the page brings it the subscription
  // the way a visit does and then tries once more.
  async function forThisDevice(call) {
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      show(false);
      return null;
    }
    try {
      return await call(subscription);
    } catch (error) {
      if (error.reason !== "not-registered") {
        throw error;
      }
    }
    await init();
    subscription = await registration.pushManager.getSubscription();
    // Where the device is not subscribed after that, init() has said why.
    return subscription && !disableBtn.hidden ? call(subscription) : null;
  }

  disableBtn.addEventListener("click", () => run(disableBtn, async () => {
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      // The browser first: from then on nothing arrives on this device,
      // whether the server can be reached or not.
      await subscription.unsubscribe();
      left.set(subscription.endpoint);
    }
    replaced.set("");
    show(false);
    await tellLeft();
    if (left.get()) {
      hintEl.textContent = t.notTold;
    }
  }));

  testBtn.addEventListener("click", () => run(testBtn, async () => {
    const answer = await forThisDevice((subscription) => post("test", { endpoint: subscription.endpoint }));
    if (answer) {
      hintEl.textContent = t.testSent;
      loadMessages();
    }
  }));

  saveNameBtn.addEventListener("click", () => run(saveNameBtn, async () => {
    if (nameIsMissing()) {
      return;
    }
    // Read now: a new registration below would put the old name into the field.
    const name = nameInput.value;
    const answer = await forThisDevice((subscription) => post("rename", { endpoint: subscription.endpoint, name: name }));
    if (answer) {
      storedName = nameOf(answer);
      nameInput.value = storedName;
      showSaveName();
      hintEl.textContent = t.nameSaved;
    }
  }));

  nameInput.addEventListener("input", showSaveName);
  nameInput.addEventListener("keydown", (event) => {
    // The return key of a phone keyboard saves, like the button does.
    if (event.key === "Enter" && !saveNameBtn.hidden) {
      saveNameBtn.click();
    }
  });

  // Dates and times the way this device writes them, in the language of the page.
  const language = document.documentElement.lang;
  const locale = [].concat(navigator.languages || []).find((tag) => tag.toLowerCase().split("-")[0] === language) || language;

  function timeOf(date) {
    return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  }

  function dayOf(date) {
    const now = new Date();
    if (date.toDateString() === now.toDateString()) {
      return t.today;
    }
    if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) {
      return t.yesterday;
    }
    const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
    return date.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", year: year });
  }

  // Where a tap on a message leads, or "" when it has no target but this page.
  function targetOf(message) {
    try {
      const url = new URL(message.url || "", location.href);
      return /^https?:$/.test(url.protocol) && url.href !== location.href ? url.href : "";
    } catch (e) {
      return "";
    }
  }

  // The page of a message, shown inside the app: a frame below a line that
  // leads back to the list. The app covers only its own path, so that any other
  // page of this server would come with the bars of a browser. Only pages of
  // this server can be shown like this. In a browser tab nothing would be won.
  let view = null;

  function isShownHere(target) {
    return standalone && new URL(target).origin === location.origin;
  }

  // Where the frame is by now, as far as this page may know it.
  function viewedAddress() {
    try {
      const { href } = view.frame.contentWindow.location;
      return href.startsWith("http") ? href : view.address;
    } catch (e) {
      return view.address;
    }
  }

  // Gives an element the focus, for screen readers and keyboards. The ring that
  // shows the focus is only for a keyboard. Safari also draws it after a tap on
  // a message, for as long as no button of the page has been tapped, so it is
  // switched off until the focus moves on.
  function moveFocus(element, byKeyboard) {
    element.style.outline = byKeyboard ? "" : "none";
    element.addEventListener("blur", () => { element.style.outline = ""; }, { once: true });
    element.focus({ preventScroll: true });
  }

  // One step back in the history of the app closes the page as well: the back
  // key of Android, or a swipe from the edge.
  function openView(address, title, opener, byKeyboard) {
    history.pushState(null, "");
    const frame = document.createElement("iframe");
    view = { frame: frame, address: address, opener: opener, byKeyboard: byKeyboard, entries: history.length };
    frame.title = title;
    frame.src = address;
    frame.addEventListener("load", () => viewLoaded(frame));
    viewerBrowserLink.href = address;
    viewerEl.append(frame);
    viewerEl.hidden = false;
    document.body.className = "viewing";
    moveFocus(viewerBackBtn, byKeyboard);
  }

  // The frame goes away with everything that runs in it, such as the picture
  // of a camera. What has come in meanwhile was not seen, so the list is loaded.
  function closeView() {
    if (!view) {
      return;
    }
    const { frame, opener, byKeyboard } = view;
    view = null;
    frame.remove();
    viewerEl.hidden = true;
    document.body.className = "";
    moveFocus(opener, byKeyboard);
    loadMessages();
  }

  function viewLoaded(frame) {
    if (!view || view.frame !== frame) {
      return;
    }
    const page = frame.contentDocument;
    if (!page) {
      // The page does not let itself be shown inside another one, or it has
      // led to another server, for example to log in. On its own it works.
      const { address } = view;
      closeView();
      location.replace(address);
      return;
    }
    view.address = viewedAddress();
    // A page without colours of its own is made for a white background, unless
    // it says that it knows a dark one.
    const scheme = page.querySelector('meta[name="color-scheme"]');
    const schemes = getComputedStyle(page.documentElement).colorScheme + " " + (scheme ? scheme.content : "");
    frame.style.background = schemes.includes("dark") ? "transparent" : "";
    // The frame shows no page of another server, so a link there leaves it.
    page.addEventListener("click", (event) => {
      const link = event.target.closest("a[href]");
      if (link && link.origin && link.origin !== location.origin && link.protocol !== "javascript:" && !link.target) {
        link.target = "_top";
      }
    }, true);
  }

  window.addEventListener("popstate", closeView);

  // Takes back the step of openView(), so that the next one leaves the app.
  // Links that were followed in the frame are steps of their own. How many of
  // them are left is not to be known, and they stay behind without an effect.
  function backToList() {
    const isOneStep = history.length === view.entries;
    closeView();
    if (isOneStep) {
      history.back();
    }
  }

  viewerBackBtn.addEventListener("click", backToList);
  viewerBrowserLink.addEventListener("click", () => {
    viewerBrowserLink.href = viewedAddress();
  });

  // A tap on a notification leads to the list, also where this page is open.
  navigator.serviceWorker.addEventListener("message", () => {
    if (view) {
      backToList();
    } else {
      loadMessages();
    }
  });

  // What a flow has sent is put into the page as text and never as HTML.
  function create(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) {
      element.textContent = text;
      element.dir = "auto";
    }
    return element;
  }

  // The message that has slid aside and shows the button that deletes it. A
  // swipe to the left brings it there, or a tap on its "x" where there is a
  // mouse. The button takes a tap of its own, because a message that was
  // deleted does not come back.
  let asking = null;
  // Whether the touch that is under way has done its work, so that it does
  // not open a link as well.
  let handled = false;

  // How far a message slides to show the button, and the least that a finger
  // has to move before the message follows it and before it changes sides.
  const OPEN_WIDTH = 96;
  const SWIPE_START = 10;
  const SWIPE_DECIDES = 24;

  function slide(card, offset) {
    card.style.transform = offset === 0 ? "" : "translateX(" + offset + "px)";
  }

  function showDelete({ card, button }, isAsking) {
    const text = isAsking ? t.deleteNow : t.deleteMessage;
    button.className = isAsking ? "delete asking" : "delete";
    button.textContent = isAsking ? text : "\\u00d7";
    button.setAttribute("aria-label", text);
    slide(card, isAsking ? -OPEN_WIDTH : 0);
  }

  function ask(message) {
    if (asking) {
      showDelete(asking, false);
    }
    asking = message;
    if (message) {
      showDelete(message, true);
    }
  }

  // A touch anywhere else takes the question back, and does nothing but that.
  // Not a click: Safari on iPhone and iPad reports none for a tap on plain text.
  document.addEventListener("pointerdown", (event) => {
    handled = asking !== null;
    if (asking && !asking.item.contains(event.target)) {
      ask(null);
    }
  });

  async function deleteMessage(id) {
    const subscription = await registration.pushManager.getSubscription();
    const { endpoint, keys } = subscription ? subscription.toJSON() : { endpoint: "", keys: {} };
    const answer = await post("delete-message", { endpoint: endpoint, auth: keys.auth, id: id });
    if (answer.ok !== true) {
      throw new Error("no answer of this server"); // a login page, for example
    }
    // A list that is still under way may have the message yet.
    loads += 1;
    drawMessages(listed.filter((message) => message.id !== id));
  }

  // Lets a finger push a message to the left, as in the mail app of a phone: a
  // short way shows the button, more than half of the width deletes at once.
  // Up and down stays with the browser, which scrolls ("touch-action").
  function addSwipe(message, isRunning, remove) {
    const { card, button } = message;
    let start = null;
    let swiping = false;
    let offset = 0;
    const isFar = () => offset < -card.offsetWidth / 2;

    card.addEventListener("pointerdown", (event) => {
      if (event.isPrimary && !isRunning()) {
        start = { id: event.pointerId, x: event.clientX, y: event.clientY, from: asking === message ? -OPEN_WIDTH : 0 };
        swiping = false;
      }
    });
    card.addEventListener("pointermove", (event) => {
      if (!start || event.pointerId !== start.id || event.pointerType === "mouse") {
        return;
      }
      if (!swiping) {
        const x = event.clientX - start.x;
        const sideways = Math.abs(x) >= SWIPE_START && Math.abs(x) > Math.abs(event.clientY - start.y);
        if (!sideways || (x > 0 && start.from === 0)) {
          return;
        }
        swiping = true;
        handled = true;
        start.x = event.clientX;
        ask(message);
        card.className = "message-card swiping";
      }
      offset = Math.max(-card.offsetWidth, Math.min(0, start.from + event.clientX - start.x));
      slide(card, offset);
      button.className = isFar() ? "delete asking far" : "delete asking";
    });
    const finish = (event) => {
      if (!start || event.pointerId !== start.id) {
        return;
      }
      const { from } = start;
      start = null;
      if (!swiping) {
        // A tap on the message that is open closes it.
        if (from < 0) {
          ask(null);
        }
        return;
      }
      swiping = false;
      card.className = "message-card";
      if (event.type === "pointercancel") {
        ask(null);
      } else if (isFar()) {
        slide(card, -card.offsetWidth);
        remove();
      } else {
        const moved = offset - from;
        ask((Math.abs(moved) < SWIPE_DECIDES ? from : moved) < 0 ? message : null);
      }
    };
    card.addEventListener("pointerup", finish);
    card.addEventListener("pointercancel", finish);
    card.addEventListener("click", (event) => {
      // A click without a pointer comes from the keyboard.
      if (handled && event.detail > 0) {
        event.preventDefault();
      }
    });
  }

  // Adds to a message what takes it out of the list.
  function addDeletion(item, card, id) {
    const button = document.createElement("button");
    const failed = create("p", "hint", t.deleteFailed);
    const message = { item, card, button };
    let running = false;
    const remove = async () => {
      running = true;
      failed.hidden = true;
      try {
        await deleteMessage(id);
      } catch (error) {
        if (error.reason === "blocked") {
          await report(error);
        }
        failed.hidden = false;
      } finally {
        running = false;
        if (asking === message) {
          ask(null);
        }
      }
    };
    button.type = "button";
    showDelete(message, false);
    failed.hidden = true;
    button.addEventListener("click", async () => {
      if (running) {
        return;
      }
      if (asking !== message) {
        ask(message);
        return;
      }
      await remove();
    });
    // A finger that taps the button right after the swipe gets no click where
    // the browser takes the tap for the end of that movement, as Chromium
    // does. So the finger itself counts, and a click that follows does nothing.
    let press = null;
    button.addEventListener("pointerdown", (event) => {
      const counts = asking === message && event.isPrimary && event.pointerType !== "mouse";
      press = counts ? { x: event.clientX, y: event.clientY } : null;
    });
    button.addEventListener("pointerup", (event) => {
      const isTap = press && Math.hypot(event.clientX - press.x, event.clientY - press.y) < SWIPE_START;
      press = null;
      if (isTap && !running) {
        remove();
      }
    });
    // Whoever moves on with a keyboard does not want to delete it either.
    button.addEventListener("blur", () => {
      if (asking === message && !running) {
        ask(null);
      }
    });
    addSwipe(message, () => running, remove);
    card.append(failed);
    item.append(button);
  }

  function drawMessage(message, isNew) {
    const date = new Date(message.at);
    const target = targetOf(message);
    const box = create(target ? "a" : "div", "message-content");
    if (target) {
      box.href = target;
    }
    const head = create("div", "message-head");
    // Below the heading for new messages the day is not known otherwise.
    const day = dayOf(date);
    const time = create("time", "", isNew && day !== t.today ? day + ", " + timeOf(date) : timeOf(date));
    time.dateTime = message.at;
    head.append(create("span", "message-title", message.title), time);
    box.append(head);
    if (message.body) {
      box.append(create("div", "message-body", message.body));
    }
    const item = create("li", isNew ? "message new" : "message");
    const card = create("div", "message-card");
    card.append(box);
    item.append(card);
    addDeletion(item, card, message.id);
    if (target && isShownHere(target)) {
      card.addEventListener("click", (event) => {
        const wantsWindow = event.ctrlKey || event.metaKey || event.shiftKey;
        if (box.contains(event.target) && !event.defaultPrevented && !wantsWindow) {
          event.preventDefault();
          // A click without a pointer comes from the keyboard.
          openView(target, message.title, box, event.detail === 0);
        }
      });
    }
    return item;
  }

  // The messages that are marked as new. The mark stays for as long as the
  // page is looked at, and goes when it is opened the next time.
  let marked = new Set();
  let opened = true;
  let drawn = "";
  let listed = [];

  function drawMessages(messages) {
    listed = messages;
    const before = seen.get();
    if (opened) {
      opened = false;
      marked = new Set();
    }
    messages.forEach(({ id }) => {
      if (before && !before.includes("," + id)) {
        marked.add(id);
      }
    });
    seen.set("," + messages.map(({ id }) => id).join(","));
    messagesNoteEl.textContent = messages.length > 0 ? "" : t.noMessages;

    const isNew = ({ id }) => marked.has(id);
    const days = new Map();
    [...messages.filter(isNew), ...messages.filter((message) => !isNew(message))].forEach((message) => {
      const heading = isNew(message) ? t.newMessages : dayOf(new Date(message.at));
      days.set(heading, [...(days.get(heading) || []), message]);
    });
    // A list that is the same is left alone: a person may be reading it.
    const state = JSON.stringify([...days]);
    if (state === drawn) {
      return;
    }
    drawn = state;
    messageListEl.replaceChildren(...[...days].flatMap(([heading, group]) => {
      const list = document.createElement("ul");
      list.append(...group.map((message) => drawMessage(message, isNew(message))));
      return [create("h2", "", heading), list];
    }));
  }

  // Loads the list of a subscribed device. Whatever goes wrong is said there
  // and leaves the rest of the page alone, except that the device is blocked.
  // Where the server does not know the device any more and "again" is set, the
  // page brings it the subscription the way a visit does.
  // Behind the page of a message nobody sees the list, and loading it would
  // tell the server that the messages were seen.
  let loads = 0;
  async function loadMessages(again) {
    if (messagesEl.hidden || view) {
      return;
    }
    loads += 1;
    const load = loads;
    try {
      const subscription = await registration.pushManager.getSubscription();
      const keys = subscription ? subscription.toJSON().keys : {};
      const { messages, badge } = await post("messages", { endpoint: subscription ? subscription.endpoint : "", auth: keys.auth });
      if (badge === 0) {
        clearBadge();
      }
      // An answer that a later request has overtaken is not shown.
      if (load === loads) {
        drawMessages(messages);
      }
    } catch (error) {
      if (error.reason === "blocked") {
        await report(error);
      } else if (error.reason === "not-registered" && again) {
        await init();
        await loadMessages();
      } else if (load === loads) {
        messagesNoteEl.textContent = t.messagesFailed;
      }
    }
  }

  // The page asks for new messages itself: on iPhone and iPad its service
  // worker is not told when a notification arrives.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      opened = true;
      loadMessages(true).catch(fail);
    }
  });
  setInterval(() => {
    if (document.visibilityState === "visible") {
      loadMessages();
    }
  }, ${MESSAGES_RELOAD_MS});

  init().then(() => {
    // A device without a name is asked for one, so its settings stay open.
    settingsEl.open = messagesEl.hidden || storedName === "";
    return loadMessages();
  }).catch(fail);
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
  // Without a click target, the subscription page. A path such as
  // "/dashboard" belongs to the server of that page.
  const navigate = event.notification.data && event.notification.data.navigate;
  const target = new URL(navigate || self.registration.scope, self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url === target && "focus" in client) {
        // The subscription page may show the page of a message: back to its list.
        client.postMessage("show-messages");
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
  DEFAULT_LANGUAGE,
  ICON_SVG,
  MANIFEST_ICONS,
  PNG_ICONS,
  TEXTS,
  escapeHtml,
  isLanguage,
  pickLanguage,
  renderIndexHtml,
  renderManifest,
  renderServiceWorker,
};
