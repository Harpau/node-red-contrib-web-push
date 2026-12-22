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
function renderIndexHtml({ title, language, publicKey, codeRequired = false }) {
  const lang = isLanguage(language) ? language : DEFAULT_LANGUAGE;
  const texts = textsFor(lang);
  const config = { publicKey, texts, codeRequired: codeRequired === true };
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
  :root { color-scheme: light dark; --page: #fff; --text: #1c1c1e; --muted: #555; --accent: #8f0000; --on-accent: #fff; --quiet: #8f0000; --field: #fff; --field-border: #767676; }
  @media (prefers-color-scheme: dark) {
    :root { --page: #1c1c1e; --text: #f2f2f7; --muted: #aeaeb2; --accent: #c62828; --on-accent: #fff; --quiet: #ff8a80; --field: #2c2c2e; --field-border: #8e8e93; }
  }
  body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; background: var(--page); color: var(--text); }
  button { font-size: 1rem; padding: .6rem 1rem; margin: 0 .5rem .5rem 0; border-radius: .4rem; border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); cursor: pointer; }
  button.secondary { background: transparent; border-color: var(--quiet); color: var(--quiet); }
  button:disabled { opacity: .6; cursor: default; }
  button[hidden], label[hidden] { display: none; }
  input { font-size: 1rem; padding: .4rem; width: 100%; box-sizing: border-box; margin: .2rem 0 1rem; border: 1px solid var(--field-border); border-radius: .3rem; background: var(--field); color: var(--text); }
  input::placeholder { color: var(--muted); opacity: 1; }
  #status { font-weight: 600; }
  .hint { color: var(--muted); font-size: .9rem; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p id="intro">${escapeHtml(intro)}</p>
<p id="status" role="status"></p>
<label id="name-label" hidden>${escapeHtml(texts.deviceName)}<input id="name" maxlength="64" autocomplete="off" aria-required="true" placeholder="${escapeHtml(texts.nameExample)}"></label>
<label id="code-label" hidden>${escapeHtml(texts.code)}<input id="code" maxlength="128" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
<button id="save-name" type="button" class="secondary" hidden>${escapeHtml(texts.saveName)}</button>
<button id="enable" type="button" hidden>${escapeHtml(texts.enable)}</button>
<button id="test" type="button" hidden>${escapeHtml(texts.test)}</button>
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

  // An endpoint that is kept across visits, until the server knows what
  // became of it. Where the browser offers no storage, it is at least known
  // for as long as the page stays open.
  function rememberedEndpoint(name) {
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
      set(endpoint) {
        inMemory = endpoint;
        try {
          if (endpoint) {
            localStorage.setItem(key, endpoint);
          } else {
            localStorage.removeItem(key);
          }
        } catch (e) { /* a later visit does not know of it */ }
      },
    };
  }
  // Of a subscription that this page gave up because it belonged to an older
  // server key. The server finds the entry of this device by it, so the
  // device keeps its name and needs no code again.
  const replaced = rememberedEndpoint("web-push-replaces");
  // Of a subscription that was given up here for good, while the server
  // could not be told. Should this be lost, the server learns it from the
  // push service with the next notification.
  const left = rememberedEndpoint("web-push-left");

  // The name in an answer of the server about this device.
  function nameOf(answer) {
    return answer && typeof answer.name === "string" ? answer.name : "";
  }

  // Saving is offered once the field says something else than the server has.
  function showSaveName() {
    saveNameBtn.hidden = disableBtn.hidden || nameInput.value.trim() === storedName;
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
  // Without a click target, the subscription page. A path such as
  // "/dashboard" belongs to the server of that page.
  const navigate = event.notification.data && event.notification.data.navigate;
  const target = new URL(navigate || self.registration.scope, self.registration.scope).href;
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
