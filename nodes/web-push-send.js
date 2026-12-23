"use strict";

const { setMaxListeners } = require("node:events");

const { deliverToAll, requestOptions } = require("../lib/delivery");
const { DeviceSelectionError, parseDeviceSelection, selectEntries } = require("../lib/devices");
const { logTime } = require("../lib/log-time");
const {
  NotificationError,
  buildNotification,
  buildSendOptions,
  chooseTapTarget,
  mergeSendOptions,
} = require("../lib/notification");
const { sendPush } = require("../lib/push-client");
const { ID_PATTERN, describeStoreError } = require("../lib/subscription-store");
const { SubscriptionError } = require("../lib/subscriptions");

// Where the title, the click URL and the icon of a node come from: a text
// of the node itself ("str"), or the name of a place to read for each
// message. Nodes saved before the choice existed carry texts.
const SOURCE_TYPES = new Set(["str", "msg", "flow", "global", "env"]);
const SOURCED_DEFAULTS = Object.freeze(["title", "url", "icon"]);

const STATUS = Object.freeze({
  invalidConfig: Object.freeze({ fill: "red", shape: "ring", text: "invalid config" }),
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  ready: Object.freeze({ fill: "green", shape: "dot", text: "ready" }),
  sending: Object.freeze({ fill: "blue", shape: "dot", text: "sending" }),
});

/**
 * The subscriptions one message goes to. `fromStore` says whether they are
 * entries of the store, whose delivery times are kept and whose expired
 * entries are removed. Blocked entries of the store get nothing.
 * Throws a SubscriptionError or DeviceSelectionError with the text for
 * msg.webPush.error; `error.unknown` then lists the names that matched nothing.
 */
async function collectTargets(msg, node, store) {
  if (node.target === "msg") {
    const raw = msg.subscription;
    if (raw === undefined || raw === null) {
      throw new SubscriptionError("msg.subscription is missing");
    }
    return { targets: Array.isArray(raw) ? raw : [raw], fromStore: false };
  }

  if (node.target === "devices") {
    // msg.devices takes the place of the node setting as soon as it is set,
    // also when it is empty: an empty list from a flow sends to nobody.
    const fromMsg = msg.devices !== undefined && msg.devices !== null;
    const selectors = fromMsg
      ? parseDeviceSelection(msg.devices, "msg.devices")
      : parseDeviceSelection(node.devices, "Devices");
    const { matched, unknown } = selectEntries(await store.list(), selectors);
    const targets = matched.filter((entry) => entry.blocked !== true);
    if (targets.length === 0) {
      const error = new DeviceSelectionError(matched.length > 0 ? "all matching devices are blocked" : "no device matches");
      error.unknown = unknown;
      throw error;
    }
    return { targets, fromStore: true, unknown };
  }

  const entries = await store.list();
  const targets = entries.filter((entry) => entry.blocked !== true);
  if (targets.length === 0) {
    throw new SubscriptionError(entries.length > 0 ? "all devices are blocked" : "no subscriptions");
  }
  return { targets, fromStore: true };
}

module.exports = function registerWebPushSendNode(RED, dependencies = {}) {
  const send = dependencies.sendPush || sendPush;
  const now = dependencies.now || (() => new Date());

  function WebPushSendNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.target = ["msg", "devices"].includes(config.target) ? config.target : "all";
    node.devices = typeof config.devices === "string" ? config.devices : "";
    node.defaults = {
      title: config.title,
      url: config.url,
      icon: config.icon,
      tag: config.tag,
    };
    node.defaultTypes = Object.fromEntries(SOURCED_DEFAULTS.map((field) => {
      const type = config[`${field}Type`];
      return [field, SOURCE_TYPES.has(type) ? type : "str"];
    }));
    node.tapOpens = config.tapOpens;
    node.sendOptionConfig = {
      ttl: config.ttl,
      urgency: config.urgency,
      topic: config.topic,
    };
    node.pushConfig = RED.nodes.getNode(config.config);

    // Ends the waiting for a repeated attempt when the node closes. Any
    // number of messages may wait at the same time; Node.js before 22.13
    // would warn about more than ten.
    const closing = new AbortController();
    setMaxListeners(0, closing.signal);
    const setStatus = (status) => {
      // A message that ends after the node was closed must not write into
      // the status of the node that took its place.
      if (!closing.signal.aborted) {
        node.status({ ...status });
      }
    };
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

    /**
     * What a setting names for this message: a property of the message, a
     * context value or an environment variable. Like the switch and change
     * nodes, this takes what cannot be read as not set.
     */
    const readSource = (name, type, msg) => new Promise((resolve) => {
      if (typeof name !== "string" || name.trim() === "") {
        resolve(undefined);
        return;
      }
      try {
        RED.util.evaluateNodeProperty(name, type, node, msg, (error, value) => resolve(error ? undefined : value));
      } catch {
        resolve(undefined);
      }
    });

    /**
     * Title, click URL, icon and tag for one message, where msg.payload does
     * not set them. The click URL of the config node stands in for this one.
     */
    const defaultsFor = async (msg) => {
      const defaults = { ...node.defaults };
      for (const field of SOURCED_DEFAULTS) {
        if (node.defaultTypes[field] !== "str") {
          defaults[field] = await readSource(node.defaults[field], node.defaultTypes[field], msg);
        }
      }
      if (String(defaults.url ?? "").trim() === "") {
        defaults.url = node.pushConfig.clickUrl;
      }
      return defaults;
    };

    node.on("input", async (msg, nodeSend, done) => {
      const forward = nodeSend || ((messages) => node.send(messages));
      const finish = done || ((error) => error && node.error(error, msg));

      const fail = (message, { keepStatus = false, unknown } = {}) => {
        msg.webPush = { sent: 0, failed: 0, expired: [], results: [], error: message };
        if (unknown) {
          msg.webPush.unknown = unknown;
        }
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
      let tapOpens;
      let options;
      try {
        notification = buildNotification(msg.payload, await defaultsFor(msg));
        tapOpens = chooseTapTarget(msg.payload, node.tapOpens);
        options = requestOptions(
          buildSendOptions(mergeSendOptions(node.sendOptionConfig, msg.pushOptions)),
          node.pushConfig.getVapidDetails(),
        );
      } catch (error) {
        fail(error instanceof NotificationError ? error.message : "notification could not be built");
        return;
      }

      const store = node.pushConfig.store;
      let selection;
      try {
        selection = await collectTargets(msg, node, store);
      } catch (error) {
        if (error instanceof SubscriptionError || error instanceof DeviceSelectionError) {
          fail(error.message, { unknown: node.target === "devices" ? error.unknown || [] : undefined });
        } else {
          // A problem on this machine, not with a push service.
          node.error(`subscription store: ${describeStoreError(error)}`);
          fail("subscription store could not be read");
        }
        return;
      }
      const { targets, fromStore, unknown } = selection;
      if (targets.length === 0) {
        fail("no subscriptions");
        return;
      }

      setStatus(STATUS.sending);
      const message = node.pushConfig.messageHistory.begin(notification, now());
      const outcomes = await deliverToAll({
        targets,
        notification,
        options,
        subscriptionOptions: node.pushConfig.subscriptionOptions(),
        send,
        order: node.pushConfig.deliveryOrder,
        // A stored device may have been removed or blocked since the message came.
        isWanted: async (raw) => !fromStore
          || store.get(raw.endpoint).then((entry) => entry !== undefined && entry.blocked !== true, () => false),
        listFor: async (raw, endpoint) => {
          const list = await node.pushConfig.listFor(message, fromStore ? raw.endpoint : endpoint);
          return list && { ...list, tapOpens };
        },
        // At once and not at the end, so that a device finds the message on its
        // page while others are still waiting for another attempt.
        onAccepted: (raw, endpoint) => node.pushConfig.keepMessage(message, fromStore ? raw.endpoint : endpoint),
        onAttempted: (raw) => node.pushConfig.messageHistory.withdraw(message, raw),
        onRetry: (number) => setStatus({ fill: "blue", shape: "ring", text: `retrying ${number}` }),
        signal: closing.signal,
        ...dependencies.timing,
      });

      const localProblems = new Map();
      const noteLocalProblem = (detail) => localProblems.set(detail, (localProblems.get(detail) || 0) + 1);
      outcomes.forEach((outcome, index) => {
        const raw = targets[index];
        if (outcome.localProblem) {
          noteLocalProblem(outcome.localProblem);
        } else if (outcome.invalid && fromStore) {
          // A stored entry that is no usable subscription fails every time,
          // and no flow can change that. One from msg.subscription is input
          // of the flow, which gets the answer in msg.webPush.
          noteLocalProblem(`${outcome.result.error} (${outcome.result.endpointHost})`);
        }
        // The id lets a flow name the device to the devices node.
        if (fromStore && typeof raw?.id === "string" && ID_PATTERN.test(raw.id)) {
          outcome.result = { ...outcome.result, id: raw.id };
        }
        // The store finds an entry by the endpoint as it is stored.
        if (fromStore && typeof raw?.endpoint === "string") {
          outcome.storedEndpoint = raw.endpoint;
        }
      });

      const expired = outcomes.filter((outcome) => outcome.expired).map((outcome) => outcome.endpoint);
      if (fromStore) {
        const gone = outcomes.filter((outcome) => outcome.expired).map((outcome) => outcome.storedEndpoint ?? outcome.endpoint);
        if (gone.length > 0) {
          try {
            await store.remove(gone);
          } catch (error) {
            node.warn(`expired subscriptions could not be removed: ${describeStoreError(error)}`);
          }
        }
        // What happened to the other entries is kept with them, for the
        // device list. A message that a newer one replaced says nothing about
        // the device: that newer one reached it.
        try {
          await store.recordDeliveries(outcomes
            .filter((outcome) => outcome.storedEndpoint !== undefined && !outcome.expired && !outcome.replaced)
            .map((outcome) => ({ endpoint: outcome.storedEndpoint, ok: outcome.result.ok, error: outcome.result.error })));
        } catch (error) {
          node.warn(`delivery times could not be noted: ${describeStoreError(error)}`);
        }
      }

      // Failures on this machine need the attention of whoever runs it, so
      // their cause goes to the log, once per cause.
      for (const [detail, count] of localProblems) {
        node.error(`${count} of ${outcomes.length} notifications failed before sending: ${detail}`);
      }

      const results = outcomes.map((outcome) => outcome.result);
      const sent = results.filter((result) => result.ok).length;
      const failed = results.length - sent;
      const unknownText = unknown && unknown.length > 0 ? `, unknown ${unknown.length}` : "";

      if (sent === 0) {
        setResultStatus("red", "dot", `failed ${failed}${unknownText}`);
      } else if (failed > 0 || unknownText) {
        setResultStatus("yellow", "dot", `sent ${sent}${failed > 0 ? `, failed ${failed}` : ""}${unknownText}`);
      } else {
        setResultStatus("green", "dot", `sent ${sent}`);
      }

      msg.webPush = { sent, failed, expired, results };
      if (unknown) {
        msg.webPush.unknown = unknown;
      }
      if (sent > 0) {
        forward([msg, null]);
      } else {
        msg.webPush.error = "no notification was accepted";
        forward([null, msg]);
      }
      finish();
    });

    node.on("close", (done) => {
      closing.abort();
      done();
    });
  }

  RED.nodes.registerType("web-push send", WebPushSendNode);
};
