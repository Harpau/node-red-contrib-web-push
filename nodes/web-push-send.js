"use strict";

const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  serializeForSubscription,
} = require("../lib/notification");
const { sendPush } = require("../lib/push-client");
const { describeStoreError } = require("../lib/subscription-store");
const { SubscriptionError, endpointHost, normalizeSubscription } = require("../lib/subscriptions");

const CONCURRENCY = 10;
const REQUEST_TIMEOUT_MS = 15000;
const EXPIRED_STATUS_CODES = new Set([404, 410]);
// Codes of network errors such as ENOTFOUND or ECONNREFUSED: fixed words, never data.
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,48}$/;

const STATUS = Object.freeze({
  invalidConfig: Object.freeze({ fill: "red", shape: "ring", text: "invalid config" }),
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  ready: Object.freeze({ fill: "green", shape: "dot", text: "ready" }),
  sending: Object.freeze({ fill: "blue", shape: "dot", text: "sending" }),
});

/**
 * The text for msg.webPush. It never repeats the message of a foreign error,
 * which could contain key material or a full endpoint.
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

const MONTHS = Object.freeze(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);

/**
 * Day and time as the Node-RED log writes them, such as "20 Dec 14:32:05".
 * A status stays until the next message, so the time alone would not say
 * which day it was, and the same text finds the matching lines in the log.
 */
function logTime(date) {
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${time}`;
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

function collectTargets(msg, target, store) {
  if (target === "msg") {
    const raw = msg.subscription;
    if (raw === undefined || raw === null) {
      throw new SubscriptionError("msg.subscription is missing");
    }
    return Promise.resolve(Array.isArray(raw) ? raw : [raw]);
  }
  return store.list();
}

module.exports = function registerWebPushSendNode(RED, dependencies = {}) {
  const send = dependencies.sendPush || sendPush;
  const now = dependencies.now || (() => new Date());

  function WebPushSendNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.target = config.target === "msg" ? "msg" : "all";
    node.defaults = {
      title: config.title,
      url: config.url,
      icon: config.icon,
      tag: config.tag,
    };
    node.sendOptionConfig = {
      ttl: config.ttl,
      urgency: config.urgency,
      topic: config.topic,
    };
    node.pushConfig = RED.nodes.getNode(config.config);

    const setStatus = (status) => node.status({ ...status });
    // The status shows the outcome of the last message and when it was.
    const setResultStatus = (fill, shape, text) => setStatus({ fill, shape, text: `${text} at ${logTime(now())}` });

    if (!node.pushConfig) {
      setStatus(STATUS.missingConfig);
    } else if (node.pushConfig.problems.length > 0) {
      setStatus(STATUS.invalidConfig);
      node.error(`web-push config: ${node.pushConfig.problems.join("; ")}`);
    } else {
      setStatus(STATUS.ready);
    }

    node.on("input", async (msg, nodeSend, done) => {
      const forward = nodeSend || ((messages) => node.send(messages));
      const finish = done || ((error) => error && node.error(error, msg));

      const fail = (message, { keepStatus = false } = {}) => {
        msg.webPush = { sent: 0, failed: 0, expired: [], results: [], error: message };
        if (!keepStatus) {
          setResultStatus("red", "ring", message);
        }
        forward([null, msg]);
        finish();
      };

      // The status already names these two; a time would add nothing.
      if (!node.pushConfig) {
        fail("web-push config is missing", { keepStatus: true });
        return;
      }
      if (node.pushConfig.problems.length > 0) {
        fail("web-push config is invalid", { keepStatus: true });
        return;
      }

      let notification;
      let options;
      try {
        notification = buildNotification(msg.payload, node.defaults);
        options = {
          ...buildSendOptions(node.sendOptionConfig),
          vapidDetails: node.pushConfig.getVapidDetails(),
          timeout: REQUEST_TIMEOUT_MS,
        };
      } catch (error) {
        fail(error instanceof NotificationError ? error.message : "notification could not be built");
        return;
      }

      let rawTargets;
      try {
        rawTargets = await collectTargets(msg, node.target, node.pushConfig.store);
      } catch (error) {
        if (error instanceof SubscriptionError) {
          fail(error.message);
        } else {
          // A problem on this machine, not with a push service.
          node.error(`subscription store: ${describeStoreError(error)}`);
          fail("subscription store could not be read");
        }
        return;
      }

      if (rawTargets.length === 0) {
        fail("no subscriptions");
        return;
      }

      setStatus(STATUS.sending);
      const subscriptionOptions = node.pushConfig.subscriptionOptions();
      const localProblems = new Map();
      const noteLocalProblem = (detail) => localProblems.set(detail, (localProblems.get(detail) || 0) + 1);

      const results = await runWithConcurrency(rawTargets, CONCURRENCY, async (raw) => {
        let subscription;
        try {
          subscription = normalizeSubscription(raw, subscriptionOptions);
        } catch (error) {
          const text = describeError(error);
          // A stored entry that is no usable subscription fails every time,
          // and no flow can change that. One from msg.subscription is input
          // of the flow, which gets the answer in msg.webPush.
          if (node.target === "all") {
            noteLocalProblem(text);
          }
          return { ok: false, endpointHost: endpointHost(raw?.endpoint), error: text };
        }
        const result = { endpointHost: endpointHost(subscription.endpoint) };
        if (subscription.name) {
          result.name = subscription.name;
        }
        try {
          const payload = serializeForSubscription(notification, subscription);
          const response = await send(subscription, payload, options);
          return { ...result, ok: true, statusCode: response.statusCode };
        } catch (error) {
          if (error?.local === true) {
            noteLocalProblem(redact(error.cause?.message || error.message, [
              options.vapidDetails.privateKey,
              subscription.keys.auth,
              subscription.keys.p256dh,
              subscription.endpoint,
            ]));
          }
          const statusCode = typeof error?.statusCode === "number" ? error.statusCode : undefined;
          return {
            ...result,
            ok: false,
            statusCode,
            expired: EXPIRED_STATUS_CODES.has(statusCode),
            endpoint: subscription.endpoint,
            error: describeError(error),
          };
        }
      });

      const expired = results.filter((r) => r.expired).map((r) => r.endpoint);
      if (expired.length > 0 && node.target === "all") {
        try {
          await node.pushConfig.store.remove(expired);
        } catch (error) {
          node.warn(`expired subscriptions could not be removed: ${describeStoreError(error)}`);
        }
      }

      // Failures on this machine need the attention of whoever runs it, so
      // their cause goes to the log, once per cause.
      for (const [detail, count] of localProblems) {
        node.error(`${count} of ${results.length} notifications failed before sending: ${detail}`);
      }

      const publicResults = results.map(({ endpoint, ...rest }) => rest);
      const sent = results.filter((r) => r.ok).length;
      const failed = results.length - sent;

      if (failed === 0) {
        setResultStatus("green", "dot", `sent ${sent}`);
      } else if (sent > 0) {
        setResultStatus("yellow", "dot", `sent ${sent}, failed ${failed}`);
      } else {
        setResultStatus("red", "dot", `failed ${failed}`);
      }

      msg.webPush = { sent, failed, expired, results: publicResults };
      if (sent > 0) {
        forward([msg, null]);
      } else {
        msg.webPush.error = "no notification was accepted";
        forward([null, msg]);
      }
      finish();
    });
  }

  RED.nodes.registerType("web-push send", WebPushSendNode);
};
