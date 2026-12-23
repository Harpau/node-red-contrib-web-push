"use strict";

// Payload format: Declarative Web Push (WebKit, Safari 18.4+ / iOS 18.4+).
// Browsers without declarative support pass the same JSON to the service
// worker shipped with the subscribe node, which shows the notification.
// See https://webkit.org/blog/16535/meet-declarative-web-push/
const DECLARATIVE_MAGIC = 8030;
const MAX_PAYLOAD_BYTES = 3072;
const DIRECTIONS = new Set(["auto", "ltr", "rtl"]);
const URGENCIES = new Set(["very-low", "low", "normal", "high"]);
const TAP_TARGETS = new Set(["list", "url"]);
const TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
// Stands in for the address of a device while a path is checked.
const ANY_SERVER = "https://device.invalid";

class NotificationError extends Error {
  constructor(message) {
    super(message);
    this.name = "NotificationError";
  }
}

function optionalString(value, field) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value !== "string") {
    throw new NotificationError(`notification ${field} must be a string`);
  }
  return value;
}

function parseWebUrl(text, name, expected) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new NotificationError(`${name} must be ${expected}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new NotificationError(`${name} must use http or https`);
  }
  return url.href;
}

function optionalAbsoluteUrl(value, field) {
  const text = optionalString(value, field);
  return text === undefined ? undefined : parseWebUrl(text, `notification ${field}`, "an absolute URL");
}

/** True for "/dashboard", but not for "//host/dashboard", which names another server. */
function isServerPath(text) {
  if (!/^\/(?![/\\])/.test(text)) {
    return false;
  }
  try {
    return new URL(text, ANY_SERVER).origin === ANY_SERVER;
  } catch {
    return false;
  }
}

/**
 * Where a tap on a notification leads: an absolute URL, or a path such as
 * "/dashboard". A path belongs to the server that a device registered with,
 * so serializeForSubscription() completes it for each device. `name` is what
 * an error calls the value. Returns undefined for a value that is not set.
 */
function parseClickTarget(value, name) {
  const text = optionalString(value, "url")?.trim();
  if (!text) {
    return undefined;
  }
  return isServerPath(text) ? text : parseWebUrl(text, name, "an absolute URL or a path such as /dashboard");
}

/**
 * Builds the notification fields from msg.payload and the node defaults.
 * A string, a number or a boolean becomes the body. An object may set title,
 * body, url, icon, image, tag, lang, dir, silent, badge and data.
 */
function buildNotification(payload, defaults = {}) {
  let source;
  if (["string", "number", "boolean"].includes(typeof payload)) {
    source = { body: String(payload) };
  } else if (payload && typeof payload === "object" && !Array.isArray(payload) && !Buffer.isBuffer(payload)) {
    source = payload;
  } else {
    throw new NotificationError("msg.payload must be a string or an object");
  }

  const notification = {
    title: optionalString(source.title, "title") ?? optionalString(defaults.title, "title"),
    body: optionalString(source.body, "body"),
    navigate: parseClickTarget(source.url ?? defaults.url, "notification url"),
    icon: optionalAbsoluteUrl(source.icon ?? defaults.icon, "icon"),
    image: optionalAbsoluteUrl(source.image, "image"),
    tag: optionalString(source.tag ?? defaults.tag, "tag"),
    lang: optionalString(source.lang, "lang"),
    dir: optionalString(source.dir, "dir"),
  };

  if (!notification.title) {
    throw new NotificationError("notification title is missing");
  }
  if (notification.dir && !DIRECTIONS.has(notification.dir)) {
    throw new NotificationError("notification dir must be auto, ltr or rtl");
  }
  if (source.silent !== undefined) {
    notification.silent = Boolean(source.silent);
  }
  if (source.badge !== undefined) {
    const badge = Number(source.badge);
    if (!Number.isInteger(badge) || badge < 0) {
      throw new NotificationError("notification badge must be a whole number >= 0");
    }
    notification.app_badge = String(badge);
  }
  if (source.data !== undefined) {
    // The data travels as JSON. A value that cannot be written as JSON, such
    // as a structure that contains itself, would otherwise fail for every
    // device when the message is serialized.
    try {
      JSON.stringify(source.data);
    } catch {
      throw new NotificationError("notification data must be a JSON value");
    }
    notification.data = source.data;
  }

  for (const key of Object.keys(notification)) {
    if (notification[key] === undefined) {
      delete notification[key];
    }
  }
  return notification;
}

/**
 * What a tap on the notification opens on a device that has a list of its
 * messages: that list ("list"), or the click target at once ("url").
 * msg.payload.tapOpens comes before the setting of the node. A node saved
 * before there was a choice has no setting and opens the list.
 */
function chooseTapTarget(payload, setting) {
  const own = optionalString(payload?.tapOpens, "tapOpens");
  if (own !== undefined && !TAP_TARGETS.has(own)) {
    throw new NotificationError("notification tapOpens must be list or url");
  }
  return own ?? (TAP_TARGETS.has(setting) ? setting : "list");
}

/**
 * Serializes the notification for one subscription. The subscription's app
 * URL completes a click target that is only a path, and is the target itself
 * when the message names none. Declarative Web Push requires a full navigate
 * URL, so the magic key is only set when there is one. Without an app URL a
 * path stays as it is, and the service worker completes it.
 *
 * `list` is there for a device that finds the message in the list of its page:
 * - `url`: that page. A tap on the notification opens it, and only a tap on
 *   the message in the list leads to the click target.
 * - `tapOpens`: "url" where a tap opens the click target at once, see
 *   chooseTapTarget(). A message without a target opens the page all the same.
 * - `badge`: the number for the icon of the app where the message brings none.
 *   It does not count for the size, so that a message fits or does not fit
 *   whatever that number is.
 */
function serializeForSubscription(notification, subscription = {}, { url, badge, tapOpens } = {}) {
  const forTarget = { ...notification };
  const page = url || subscription.appUrl;
  if (url && tapOpens !== "url") {
    forTarget.navigate = url;
  } else if (page) {
    forTarget.navigate = new URL(forTarget.navigate ?? page, page).href;
  }

  const message = forTarget.navigate && !forTarget.navigate.startsWith("/")
    ? { web_push: DECLARATIVE_MAGIC, notification: forTarget }
    : { notification: forTarget };

  // Safari 18.4 to 18.6 read the badge count inside "notification", Safari 26
  // and later only next to it. Each ignores the other place, so the count is
  // sent in both.
  const withBadge = (count) => ({ ...message, notification: { ...forTarget, app_badge: count }, app_badge: count });
  const ownBadge = forTarget.app_badge;

  const json = JSON.stringify(ownBadge === undefined ? message : withBadge(ownBadge));
  if (Buffer.byteLength(json, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new NotificationError(`notification is larger than ${MAX_PAYLOAD_BYTES} bytes`);
  }
  return ownBadge === undefined && badge !== undefined ? JSON.stringify(withBadge(String(badge))) : json;
}

function buildSendOptions({ ttl, urgency, topic } = {}) {
  const options = {};
  const ttlNumber = Number(ttl);
  if (ttl !== undefined && ttl !== "") {
    if (!Number.isInteger(ttlNumber) || ttlNumber < 0 || ttlNumber > 2419200) {
      throw new NotificationError("TTL must be a whole number of seconds between 0 and 2419200");
    }
    options.TTL = ttlNumber;
  }
  if (urgency) {
    if (!URGENCIES.has(urgency)) {
      throw new NotificationError("urgency must be very-low, low, normal or high");
    }
    options.urgency = urgency;
  }
  if (topic) {
    if (!TOPIC_PATTERN.test(topic)) {
      throw new NotificationError("topic must be 1 to 32 characters from A-Z, a-z, 0-9, - and _");
    }
    options.topic = topic;
  }
  return options;
}

const PUSH_OPTION_KEYS = Object.freeze(["ttl", "urgency", "topic"]);

/**
 * TTL, urgency and topic for one message: the node settings, with the values
 * of msg.pushOptions in their place where it names them. `undefined` and
 * `null` leave a setting as it is; an empty topic sends without a topic.
 * The result goes to buildSendOptions(), which checks the values.
 */
function mergeSendOptions(settings = {}, overrides) {
  if (overrides === undefined || overrides === null) {
    return { ...settings };
  }
  if (typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new NotificationError("msg.pushOptions must be an object");
  }
  const merged = { ...settings };
  for (const [key, value] of Object.entries(overrides)) {
    // A misspelled key would otherwise be ignored without a word.
    if (!PUSH_OPTION_KEYS.includes(key)) {
      throw new NotificationError(`msg.pushOptions has an unknown key: ${String(key).slice(0, 32)}`);
    }
    if (value === undefined || value === null) {
      continue;
    }
    if (key === "ttl") {
      const digits = typeof value === "number" ? Number.isInteger(value) && value >= 0 : typeof value === "string" && /^\d{1,9}$/.test(value.trim());
      if (!digits) {
        throw new NotificationError("TTL must be a whole number of seconds between 0 and 2419200");
      }
      merged.ttl = typeof value === "number" ? value : Number(value.trim());
    } else if (typeof value !== "string") {
      throw new NotificationError(`msg.pushOptions.${key} must be a string`);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

module.exports = {
  MAX_PAYLOAD_BYTES,
  NotificationError,
  buildNotification,
  buildSendOptions,
  chooseTapTarget,
  mergeSendOptions,
  parseClickTarget,
  serializeForSubscription,
};
