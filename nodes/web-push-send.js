"use strict";

const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  serializeForSubscription,
} = require("../lib/notification");
const { sendPush } = require("../lib/push-client");
const { SubscriptionError, endpointHost, normalizeSubscription } = require("../lib/subscriptions");

const CONCURRENCY = 10;
const REQUEST_TIMEOUT_MS = 15000;
const EXPIRED_STATUS_CODES = new Set([404, 410]);

const STATUS = Object.freeze({
  invalidConfig: Object.freeze({ fill: "red", shape: "ring", text: "invalid config" }),
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  sending: Object.freeze({ fill: "blue", shape: "dot", text: "sending" }),
});

function describeError(error) {
  if (error instanceof SubscriptionError || error instanceof NotificationError) {
    return error.message;
  }
  if (typeof error?.statusCode === "number") {
    return `push service answered HTTP ${error.statusCode}`;
  }
  if (error?.code === "ETIMEDOUT" || /timeout/i.test(error?.message || "")) {
    return "push service timed out";
  }
  return "push service not reachable";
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
    node.sentCount = 0;
    node.failedCount = 0;

    const setStatus = (status) => node.status({ ...status });
    const setCountStatus = () => {
      const parts = [];
      if (node.sentCount > 0) parts.push(`sent ${node.sentCount}`);
      if (node.failedCount > 0) parts.push(`failed ${node.failedCount}`);
      setStatus({
        fill: node.failedCount > 0 ? "yellow" : "green",
        shape: "dot",
        text: parts.join(", ") || "ready",
      });
    };

    if (!node.pushConfig) {
      setStatus(STATUS.missingConfig);
    } else if (node.pushConfig.problems.length > 0) {
      setStatus(STATUS.invalidConfig);
      node.error(`web-push config: ${node.pushConfig.problems.join("; ")}`);
    } else {
      setCountStatus();
    }

    node.on("input", async (msg, nodeSend, done) => {
      const forward = nodeSend || ((messages) => node.send(messages));
      const finish = done || ((error) => error && node.error(error, msg));

      const fail = (message, details = {}) => {
        msg.webPush = { sent: 0, failed: details.failed ?? 0, expired: details.expired ?? [], results: details.results ?? [], error: message };
        forward([null, msg]);
        finish();
      };

      if (!node.pushConfig) {
        fail("web-push config is missing");
        return;
      }
      if (node.pushConfig.problems.length > 0) {
        fail("web-push config is invalid");
        return;
      }

      let notification;
      let options;
      let rawTargets;
      try {
        notification = buildNotification(msg.payload, node.defaults);
        options = {
          ...buildSendOptions(node.sendOptionConfig),
          vapidDetails: node.pushConfig.getVapidDetails(),
          timeout: REQUEST_TIMEOUT_MS,
        };
        rawTargets = await collectTargets(msg, node.target, node.pushConfig.store);
      } catch (error) {
        fail(describeError(error));
        return;
      }

      if (rawTargets.length === 0) {
        fail("no subscriptions");
        return;
      }

      setStatus(STATUS.sending);
      const subscriptionOptions = node.pushConfig.subscriptionOptions();

      const results = await runWithConcurrency(rawTargets, CONCURRENCY, async (raw) => {
        let subscription;
        try {
          subscription = normalizeSubscription(raw, subscriptionOptions);
        } catch (error) {
          return { ok: false, endpointHost: endpointHost(raw?.endpoint), error: describeError(error) };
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
          node.warn(`web-push: expired subscriptions could not be removed: ${error.message}`);
        }
      }

      const publicResults = results.map(({ endpoint, ...rest }) => rest);
      const sent = results.filter((r) => r.ok).length;
      const failed = results.length - sent;

      node.sentCount += sent;
      node.failedCount += failed;
      setCountStatus();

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
