"use strict";

const crypto = require("node:crypto");

const { decodeBase64Url } = require("./base64url");

const MAX_ENDPOINT_LENGTH = 2048;
const MAX_NAME_LENGTH = 64;
const MAX_APP_URL_LENGTH = 2048;
const P256DH_BYTES = 65;
const AUTH_BYTES = 16;

// Push services of the browsers that support standard Web Push. A
// subscription endpoint is a URL chosen by the browser, so it comes from
// untrusted input. Without this list a crafted subscription could make
// Node-RED send POST requests to arbitrary hosts, including internal ones.
const KNOWN_PUSH_SERVICE_SUFFIXES = Object.freeze([
  "fcm.googleapis.com", // Chrome, Edge on Android, Opera, Samsung Internet
  "push.services.mozilla.com", // Firefox
  "push.apple.com", // Safari on macOS, iOS and iPadOS
  "notify.windows.com", // Edge on Windows
]);

// Hosts that are accepted only by their exact name, without subdomains.
const KNOWN_PUSH_SERVICE_HOSTS = Object.freeze([
  // Chrome Beta, Dev and Canary: every channel other than stable, see
  // components/push_messaging/push_messaging_constants.cc in Chromium.
  "jmt17.google.com",
]);

// How a config node names a further push service: "push.example.com",
// "10.0.0.5:8443", or an address of it such as "https://push.example.com/up".
const PUSH_SERVICE_PATTERN = /^(?:https:\/\/)?((?:\[[0-9a-f:.]+\]|[^\s:/?#@[\]]+)(?::\d{1,5})?)(?:[/?#].*)?$/i;
// A host as the URL parser writes it. "*.example.com" is none: no wildcards.
const HOST_PATTERN = /^(?:[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?|\[[0-9a-f:.]+\])(?::\d+)?$/;

class SubscriptionError extends Error {
  constructor(message) {
    super(message);
    this.name = "SubscriptionError";
  }
}

/** True when the bytes are a point on the P-256 curve, in uncompressed form. */
function isP256Point(bytes) {
  try {
    crypto.ECDH.convertKey(bytes, "prime256v1");
    return true;
  } catch {
    return false;
  }
}

function hostMatchesSuffix(host, suffix) {
  return host === suffix || host.endsWith(`.${suffix}`);
}

/** The host that an entry of the push service list names, or null when it names none. */
function pushServiceHost(entry) {
  const match = PUSH_SERVICE_PATTERN.exec(entry);
  if (!match) {
    return null;
  }
  try {
    const { host } = new URL(`https://${match[1]}`);
    return HOST_PATTERN.test(host) ? host : null;
  } catch {
    return null;
  }
}

/**
 * Reads the push services that a config node allows next to the known ones:
 * host names, separated by commas. Each stands for exactly this host; another
 * port than 443 has to be named. The address of a service counts as its host.
 * Returns { hosts, invalid }, where `invalid` holds the positions of entries
 * that name no host. Only the positions: a pasted address can hold a password.
 */
function parsePushServices(text) {
  const hosts = [];
  const invalid = [];
  const entries = String(text ?? "").split(/[\s,;]+/).filter(Boolean);
  entries.forEach((entry, index) => {
    const host = pushServiceHost(entry);
    if (host) {
      hosts.push(host);
    } else {
      invalid.push(index + 1);
    }
  });
  return { hosts, invalid };
}

/** `pushServices` are the hosts that parsePushServices() returned. */
function isAllowedEndpoint(url, { pushServices = [] } = {}) {
  return KNOWN_PUSH_SERVICE_HOSTS.includes(url.hostname)
    || KNOWN_PUSH_SERVICE_SUFFIXES.some((suffix) => hostMatchesSuffix(url.hostname, suffix))
    || pushServices.includes(url.host);
}

function parseEndpoint(endpoint, options) {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH) {
    throw new SubscriptionError("subscription endpoint is missing or too long");
  }

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new SubscriptionError("subscription endpoint is not a valid URL");
  }

  if (url.protocol !== "https:") {
    throw new SubscriptionError("subscription endpoint must use https");
  }
  if (url.username || url.password) {
    throw new SubscriptionError("subscription endpoint must not contain credentials");
  }
  if (!isAllowedEndpoint(url, options)) {
    throw Object.assign(new SubscriptionError("subscription endpoint is not a known push service"), { unknownHost: url.host });
  }

  return url;
}

function parseOptionalAppUrl(appUrl) {
  if (appUrl === undefined || appUrl === null || appUrl === "") {
    return undefined;
  }
  if (typeof appUrl !== "string" || appUrl.length > MAX_APP_URL_LENGTH) {
    throw new SubscriptionError("app URL is invalid");
  }
  let url;
  try {
    url = new URL(appUrl);
  } catch {
    throw new SubscriptionError("app URL is invalid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SubscriptionError("app URL must use http or https");
  }
  url.hash = "";
  return url.href;
}

/**
 * A device name as it is stored: without control characters and surrounding
 * white space, at most 64 characters. Returns undefined for an empty name.
 * The name is a label for humans that a device chooses for itself.
 */
function cleanDeviceName(name) {
  // U+0000 to U+001F and U+007F are the control characters, such as line breaks and tabs.
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_NAME_LENGTH).trim();
  return cleaned || undefined;
}

function parseOptionalName(name) {
  if (name === undefined || name === null) {
    return undefined;
  }
  if (typeof name !== "string") {
    throw new SubscriptionError("subscription name must be a string");
  }
  return cleanDeviceName(name);
}

/**
 * Checks a PushSubscription (as produced by PushSubscription.toJSON()) and
 * returns a clean copy with only the keys this package uses.
 */
function normalizeSubscription(input, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SubscriptionError("subscription must be an object");
  }

  const url = parseEndpoint(input.endpoint, options);
  const keys = input.keys;
  if (!keys || typeof keys !== "object") {
    throw new SubscriptionError("subscription keys are missing");
  }

  // A key of the right length that is no point on the curve would only fail
  // later, when a message is encrypted for it.
  const p256dh = decodeBase64Url(keys.p256dh);
  if (!p256dh || p256dh.length !== P256DH_BYTES || p256dh[0] !== 0x04 || !isP256Point(p256dh)) {
    throw new SubscriptionError("subscription key p256dh is invalid");
  }
  const auth = decodeBase64Url(keys.auth);
  if (!auth || auth.length !== AUTH_BYTES) {
    throw new SubscriptionError("subscription key auth is invalid");
  }

  const normalized = {
    endpoint: url.href,
    keys: {
      p256dh: keys.p256dh,
      auth: keys.auth,
    },
  };

  const name = parseOptionalName(input.name);
  if (name) {
    normalized.name = name;
  }
  const appUrl = parseOptionalAppUrl(input.appUrl);
  if (appUrl) {
    normalized.appUrl = appUrl;
  }

  return normalized;
}

function endpointHost(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return "invalid";
  }
}

module.exports = {
  KNOWN_PUSH_SERVICE_HOSTS,
  KNOWN_PUSH_SERVICE_SUFFIXES,
  MAX_NAME_LENGTH,
  SubscriptionError,
  cleanDeviceName,
  endpointHost,
  normalizeSubscription,
  parsePushServices,
};
