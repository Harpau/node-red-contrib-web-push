"use strict";

const { setTimeout: sleep } = require("node:timers/promises");

const { logTime, timeOfDay } = require("./log-time");
const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  serializeForSubscription,
} = require("./notification");
const { SubscriptionError, endpointHost, normalizeSubscription } = require("./subscriptions");

// deliver() sends one notification to one subscription: what the config node
// does for a test notification. deliverToAll() does that for every target of
// a message and tries again what failed for a passing reason, for the send
// node.

const CONCURRENCY = 10;
const REQUEST_TIMEOUT_MS = 15000;
// When a message is tried again, counted from its first attempt, and the time
// after which no further attempt starts. A push service that just failed gets
// a pause in any case, also when the first attempt itself took that long.
const RETRY_AT_MS = Object.freeze([10000, 45000]);
const RETRY_PAUSE_MS = 5000;
const RETRY_LIMIT_MS = 60000;
const EXPIRED_STATUS_CODES = new Set([404, 410]);
// Codes of network errors such as ENOTFOUND or ECONNREFUSED: fixed words, never data.
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,48}$/;
// The ones that a network has while it is down: no name server, no route, no
// answer. A refused certificate, for example, would be refused again.
const PASSING_ERROR_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
]);
// A test that arrives hours later would only confuse.
const TEST_TTL_SECONDS = 300;

function isTimeout(error) {
  return error?.code === "ETIMEDOUT" || /timeout/i.test(error?.message || "");
}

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
  if (isTimeout(error)) {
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

/** True when the same request may succeed a moment later: overload, a failing push service, no network. */
function isPassing(error) {
  if (error?.local === true) {
    return false;
  }
  if (typeof error?.statusCode === "number") {
    return error.statusCode === 429 || error.statusCode >= 500;
  }
  return isTimeout(error) || PASSING_ERROR_CODES.has(error?.code);
}

/** How long a push service asks to be left alone: Retry-After, in seconds or as a date. */
function retryAfterMs(error) {
  const value = String(error?.headers?.["retry-after"] ?? "").trim();
  if (/^\d{1,9}$/.test(value)) {
    return Number(value) * 1000;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? 0 : Math.max(0, date - Date.now());
}

/**
 * Sends `notification` to one subscription, which may come from the store
 * or from a flow. `listFor(endpoint)` describes the list of messages on that
 * device for serializeForSubscription(), or is undefined where it has none.
 * Never rejects. Resolves with:
 * - `result`: the entry for msg.webPush.results (host, name, ok, status, error)
 * - `endpoint`: the checked endpoint, unless the subscription was unusable
 * - `expired`: the push service reported the subscription as gone
 * - `invalid`: the subscription itself is unusable; nothing was sent
 * - `passing`: the cause may be gone a moment later; `retryAfterMs` is the
 *   pause that the push service asks for
 * - `localProblem`: cause of a failure on this machine, safe for the log
 */
async function deliver({ subscription: raw, notification, options, subscriptionOptions, send, listFor = async () => undefined }) {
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
    const payload = serializeForSubscription(notification, subscription, await listFor(subscription.endpoint));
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
      passing: isPassing(error),
      retryAfterMs: retryAfterMs(error),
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

/**
 * Keeps a repeated message from undoing a newer one. A tag or a topic says
 * that a message takes the place of the one before it. When the newer message
 * reached a device while the older one still waited for its next attempt, the
 * older one must not follow. Shared by all send nodes of a config node: the
 * alarm and the all-clear often come from two of them.
 */
class DeliveryOrder {
  // The messages under way. A Set keeps them in the order they came.
  #messages = new Set();

  begin({ tag, topic }) {
    const message = { tag, topic, replacedAt: new Set() };
    this.#messages.add(message);
    return message;
  }

  accepted(message, endpoint) {
    for (const older of this.#messages) {
      if (older === message) {
        return;
      }
      if ((message.tag && older.tag === message.tag) || (message.topic && older.topic === message.topic)) {
        older.replacedAt.add(endpoint);
      }
    }
  }

  end(message) {
    this.#messages.delete(message);
  }
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Waits, unless `signal` ends the waiting. Resolves with false when it did. */
function pause(ms, signal) {
  return sleep(ms, undefined, { signal }).then(() => true, () => false);
}

/**
 * Sends `notification` to every target, a few at a time. What failed for a
 * passing reason is tried up to two more times within a minute, always after
 * all other targets had their turn, so that nobody waits for a device that
 * cannot be reached. Never rejects. Resolves with the outcomes of deliver()
 * in the order of the targets. A result names its `attempts` when it took
 * more than one, and an outcome is `replaced` when a newer message with the
 * same tag or topic got through first.
 *
 * - `order`: the DeliveryOrder of the config node
 * - `isWanted(target)`: asked before a target is tried again, as a device can
 *   be removed or blocked in the meantime
 * - `listFor(target, endpoint)`: the list of messages on this device, see
 *   deliver(), asked right before every attempt
 * - `onAccepted(target, endpoint)`: told at once which target a push service
 *   accepted the notification for, while others may still be waiting
 * - `onAttempted(target)`: told when an attempt is over, however it went
 * - `onRetry(number)`: told how many targets wait for their next attempt
 * - `signal`: ends the waiting when the node closes
 */
async function deliverToAll({
  targets,
  notification,
  options,
  subscriptionOptions,
  send,
  order,
  isWanted = async () => true,
  listFor = async () => undefined,
  onAccepted = async () => {},
  onAttempted = () => {},
  onRetry = () => {},
  signal,
  clock = () => performance.now(),
  wait = pause,
}) {
  const startedAt = clock();
  const message = order.begin({ tag: notification.tag, topic: options.topic });

  const attempt = async (target, attempts, attemptOptions) => {
    const outcome = await deliver({
      subscription: target,
      notification,
      options: attemptOptions,
      subscriptionOptions,
      send,
      listFor: (endpoint) => listFor(target, endpoint),
    });
    if (outcome.result.ok) {
      order.accepted(message, outcome.endpoint);
      await onAccepted(target, outcome.endpoint);
    }
    onAttempted(target);
    if (outcome.passing) {
      outcome.notBefore = clock() + outcome.retryAfterMs;
    }
    if (attempts > 1) {
      outcome.result.attempts = attempts;
    }
    return outcome;
  };
  const isReplaced = (outcome) => outcome.passing === true && message.replacedAt.has(outcome.endpoint);
  const isOpen = (outcome) => outcome.passing === true && !isReplaced(outcome);

  const outcomes = await runWithConcurrency(targets, CONCURRENCY, (target) => attempt(target, 1, options));

  for (const retryAt of RETRY_AT_MS) {
    const nextAt = Math.max(startedAt + retryAt, clock() + RETRY_PAUSE_MS);
    const age = nextAt - startedAt;
    if (age > RETRY_LIMIT_MS || (options.TTL !== undefined && age >= options.TTL * 1000)) {
      break;
    }
    const open = [...outcomes.keys()].filter((index) => isOpen(outcomes[index]) && outcomes[index].notBefore <= nextAt);
    if (open.length === 0) {
      continue;
    }
    onRetry(open.length);
    if (!(await wait(nextAt - clock(), signal))) {
      break;
    }
    await runWithConcurrency(open, CONCURRENCY, async (index) => {
      const elapsed = clock() - startedAt;
      if (elapsed > RETRY_LIMIT_MS || !isOpen(outcomes[index]) || !(await isWanted(targets[index]))) {
        return;
      }
      // The time to live counts from the first attempt.
      const attemptOptions = options.TTL === undefined
        ? options
        : { ...options, TTL: Math.max(0, options.TTL - Math.ceil(elapsed / 1000)) };
      outcomes[index] = await attempt(targets[index], (outcomes[index].result.attempts ?? 1) + 1, attemptOptions);
    });
  }

  order.end(message);
  return outcomes.map((outcome) => (isReplaced(outcome)
    ? { ...outcome, replaced: true, result: { ...outcome.result, error: "replaced by a newer message" } }
    : outcome));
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
 * time of day says enough. `url` is the click URL of the config node: a tap
 * on a test leads where a tap on any other notification does.
 */
function buildTestNotification(date, { title, text, url } = {}) {
  return {
    notification: buildNotification({
      title: title || "Node-RED",
      body: text ? `${text} (${timeOfDay(date)})` : `Test notification (${logTime(date)})`,
      url,
      tag: "web-push-test",
    }),
    sendOptions: buildSendOptions({ ttl: TEST_TTL_SECONDS, urgency: "high" }),
  };
}

module.exports = {
  DeliveryOrder,
  REQUEST_TIMEOUT_MS,
  buildTestNotification,
  deliver,
  deliverToAll,
  describeError,
  redact,
  requestOptions,
};
