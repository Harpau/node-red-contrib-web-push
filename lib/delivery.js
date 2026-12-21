"use strict";

const { logTime, timeOfDay } = require("./log-time");
const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  serializeForSubscription,
} = require("./notification");
const { SubscriptionError, endpointHost, normalizeSubscription } = require("./subscriptions");

// One notification for one subscription: what the send node does for every
// target, and what the config node does for a test notification.

const REQUEST_TIMEOUT_MS = 15000;
const EXPIRED_STATUS_CODES = new Set([404, 410]);
// Codes of network errors such as ENOTFOUND or ECONNREFUSED: fixed words, never data.
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,48}$/;
// A test that arrives hours later would only confuse.
const TEST_TTL_SECONDS = 300;

/**
 * The text for msg.webPush and for lists. It never repeats the message of a
 * foreign error, which could contain key material or a full endpoint.
 */
function describeError(error) {
  if (error instanceof SubscriptionError || error instanceof NotificationError) {
    return error.message;
  }
  if (typeof error?.statusCode === "number") {
    return `push service answered HTTP ${error.statusCode}`;
  }
  if (error?.local === true) {
    // Raised by lib/push-client.js with a fixed text: nothing was sent.
    return error.message;
  }
  if (error?.code === "ETIMEDOUT" || /timeout/i.test(error?.message || "")) {
    return "push service timed out";
  }
  const code = typeof error?.code === "string" && ERROR_CODE_PATTERN.test(error.code) ? ` (${error.code})` : "";
  return `push service not reachable${code}`;
}

/** Replaces key material and full endpoints in a text that goes to the log. */
function redact(text, secrets) {
  let result = String(text);
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 8) {
      result = result.split(secret).join("[redacted]");
    }
  }
  return result;
}

/**
 * Sends `notification` to one subscription, which may come from the store
 * or from a flow. Never rejects. Resolves with:
 * - `result`: the entry for msg.webPush.results (host, name, ok, status, error)
 * - `endpoint`: the checked endpoint, unless the subscription was unusable
 * - `expired`: the push service reported the subscription as gone
 * - `invalid`: the subscription itself is unusable; nothing was sent
 * - `localProblem`: cause of a failure on this machine, safe for the log
 */
async function deliver({ subscription: raw, notification, options, subscriptionOptions, send }) {
  let subscription;
  try {
    subscription = normalizeSubscription(raw, subscriptionOptions);
  } catch (error) {
    return {
      invalid: true,
      expired: false,
      result: { ok: false, endpointHost: endpointHost(raw?.endpoint), error: describeError(error) },
    };
  }

  const result = { endpointHost: endpointHost(subscription.endpoint) };
  if (subscription.name) {
    result.name = subscription.name;
  }
  try {
    const payload = serializeForSubscription(notification, subscription);
    const response = await send(subscription, payload, options);
    return {
      endpoint: subscription.endpoint,
      expired: false,
      result: { ...result, ok: true, statusCode: response.statusCode },
    };
  } catch (error) {
    const statusCode = typeof error?.statusCode === "number" ? error.statusCode : undefined;
    const expired = EXPIRED_STATUS_CODES.has(statusCode);
    const outcome = {
      endpoint: subscription.endpoint,
      expired,
      result: { ...result, ok: false, statusCode, expired, error: describeError(error) },
    };
    if (error?.local === true) {
      outcome.localProblem = redact(error.cause?.message || error.message, [
        options.vapidDetails?.privateKey,
        subscription.keys.auth,
        subscription.keys.p256dh,
        subscription.endpoint,
      ]);
    }
    return outcome;
  }
}

/** The options every request to a push service gets, next to TTL, urgency and topic. */
function requestOptions(sendOptions, vapidDetails) {
  return { ...sendOptions, vapidDetails, timeout: REQUEST_TIMEOUT_MS };
}

/**
 * The notification behind "Send test" in the device list and behind the test
 * button of the subscription page. The time tells one test from the next; the
 * tag lets a new test replace the one before.
 *
 * The device list sends a fixed English text with the day, like the status of
 * the nodes. The page brings its own title and its word for a test in its
 * language (`text`): the person who asked is looking at the device, so the
 * time of day says enough.
 */
function buildTestNotification(date, { title, text } = {}) {
  return {
    notification: buildNotification({
      title: title || "Node-RED",
      body: text ? `${text} (${timeOfDay(date)})` : `Test notification (${logTime(date)})`,
      tag: "web-push-test",
    }),
    sendOptions: buildSendOptions({ ttl: TEST_TTL_SECONDS, urgency: "high" }),
  };
}

module.exports = {
  REQUEST_TIMEOUT_MS,
  buildTestNotification,
  deliver,
  describeError,
  redact,
  requestOptions,
};
