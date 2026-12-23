"use strict";

const os = require("node:os");
const path = require("node:path");

const { DeliveryOrder, buildTestNotification, deliver, requestOptions } = require("../lib/delivery");
const { describeDevice, describeDevices } = require("../lib/devices");
const { isCrossSiteRequest, isJsonRequest, readJsonBody } = require("../lib/http-routes");
const { DEFAULT_HISTORY_SIZE, MessageHistory, historyPath, parseHistorySize } = require("../lib/message-history");
const { parseClickTarget } = require("../lib/notification");
const { generateVapidKeys, sendPush } = require("../lib/push-client");
const {
  ID_PATTERN,
  SubscriptionStore,
  defaultStorePath,
  describeStoreError,
} = require("../lib/subscription-store");
const { cleanDeviceName, parsePushServices } = require("../lib/subscriptions");
const { normalizeVapidKey, validateVapidDetails } = require("../lib/vapid");

// Small on purpose: the subscribe page may be reachable by strangers, and
// every stored subscription receives the notifications sent to all.
const DEFAULT_MAX_SUBSCRIPTIONS = 20;

// The routes of the device list. The name does not contain the default path
// of the subscribe page ("/web-push"): a proxy rule that opens that page to
// the internet must not open these routes along with it.
const DEVICES_ROUTE = "/webpush-admin/:config/devices";
const DEVICE_ACTION_ROUTE = `${DEVICES_ROUTE}/:device/:action`;

function resolveUserDir(RED) {
  return RED.settings?.userDir || path.join(os.homedir(), ".node-red");
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * What the device list can do to one device. Each returns the answer for
 * the editor, or null when the store has no device with this id.
 */
const DEVICE_ACTIONS = Object.freeze({
  async rename(node, deviceId, body) {
    if (typeof body?.name !== "string") {
      throw httpError(400, "name must be a string");
    }
    const entry = await node.store.rename(deviceId, cleanDeviceName(body.name));
    return entry ? { device: describeDevice(entry) } : null;
  },
  async block(node, deviceId) {
    const [entry] = await node.store.setBlocked([deviceId], true);
    return entry ? { device: describeDevice(entry) } : null;
  },
  async unblock(node, deviceId) {
    const [entry] = await node.store.setBlocked([deviceId], false);
    return entry ? { device: describeDevice(entry) } : null;
  },
  async remove(node, deviceId) {
    const [entry] = await node.store.removeByIds([deviceId]);
    return entry ? { removed: describeDevice(entry) } : null;
  },
  test(node, deviceId) {
    return node.sendTestNotification(deviceId);
  },
});

module.exports = function registerWebPushConfigNode(RED, dependencies = {}) {
  const createKeys = dependencies.generateVapidKeys || generateVapidKeys;
  const send = dependencies.sendPush || sendPush;
  const now = dependencies.now || (() => new Date());
  // The config nodes that are running, so that a route can tell them from
  // any other node with the id it was called with.
  const configNodes = new WeakSet();

  function WebPushConfigNode(config) {
    RED.nodes.createNode(this, config);

    const credentials = this.credentials || {};
    const maxSubscriptions = Number.parseInt(config.maxSubscriptions, 10);

    this.name = config.name;
    this.subject = typeof config.subject === "string" ? config.subject.trim() : "";
    this.publicKey = normalizeVapidKey(config.publicKey);
    this.maxSubscriptions = Number.isInteger(maxSubscriptions) && maxSubscriptions > 0
      ? maxSubscriptions
      : DEFAULT_MAX_SUBSCRIPTIONS;

    const privateKey = normalizeVapidKey(credentials.privateKey);
    this.problems = validateVapidDetails({ subject: this.subject, publicKey: this.publicKey, privateKey });

    // Kept in a closure so it never appears on the node object, in logs or in errors.
    this.getVapidDetails = () => ({ subject: this.subject, publicKey: this.publicKey, privateKey });

    // Where a tap leads when the send node names nothing. A value that is no
    // address must not keep an alarm from being sent, so it is only reported.
    try {
      this.clickUrl = parseClickTarget(config.clickUrl, "click URL");
    } catch (error) {
      this.warn(`${error.message}: it is ignored, and a tap opens the subscription page`);
    }
    this.deliveryOrder = new DeliveryOrder();

    // Push services next to the ones of the known browsers. Whatever is not
    // named stays blocked, so a mistake here never opens anything.
    const { hosts, invalid } = parsePushServices(config.pushServices);
    this.pushServices = hosts;
    if (invalid.length > 0) {
      this.warn(`push services: entry ${invalid.join(", ")} of the list names no host and is ignored`);
    }
    if (config.allowAnyEndpoint === true) {
      // The switch of versions before 0.8.0 that let any host in.
      this.warn("push services: only the ones named in the config node are allowed now, next to those of the known browsers");
    }

    const storePath = defaultStorePath(resolveUserDir(RED), this.id);
    this.store = dependencies.store || new SubscriptionStore({
      filePath: storePath,
      maxSubscriptions: this.maxSubscriptions,
      warn: (message) => this.warn(message),
    });

    // The last messages of each device, for the list on the subscription page.
    this.messageHistory = new MessageHistory({
      filePath: historyPath(storePath),
      size: parseHistorySize(config.historySize) ?? DEFAULT_HISTORY_SIZE,
      warn: (message) => this.warn(message),
    });
    if (this.messageHistory.size === 0) {
      // Whoever switches the history off does not want to find it on the disk.
      this.messageHistory.erase();
    } else {
      // A device that is gone takes its messages along.
      this.store.onChange(async () => this.messageHistory.keepOnly(await this.store.list()));
    }

    /**
     * Keeps a message of messageHistory.begin() for the device with this
     * endpoint, once a push service has accepted it. Only devices of the
     * store have a page that could show it. Never rejects: a message counts
     * as sent, whether it is kept or not.
     */
    this.keepMessage = async (message, endpoint) => {
      if (this.messageHistory.size === 0) {
        return;
      }
      const entry = await this.store.get(endpoint).catch(() => undefined);
      if (entry) {
        await this.messageHistory.add(message, entry);
      }
    };

    /**
     * What this message has to know about the list on the device with this
     * endpoint, or undefined where there is none:
     * - `url`: the page with the list
     * - `badge`: the number for the icon of the app once the message has
     *   arrived, which is how many messages the device has not seen in its
     *   list. Undefined where the message brings a number.
     * messageHistory.withdraw() has to follow. Never rejects.
     */
    this.listFor = async (message, endpoint) => {
      if (this.messageHistory.size === 0) {
        return undefined;
      }
      const entry = await this.store.get(endpoint).catch(() => undefined);
      return entry && { url: entry.appUrl, badge: await this.messageHistory.expect(message, entry) };
    };

    this.subscriptionOptions = () => ({ pushServices: this.pushServices });

    /**
     * Sends a test notification to one device of the store: a fixed one, or
     * with the `title` and `text` of the subscription page that asks for it.
     * Resolves with what the push service said, or with null for an unknown
     * device. Rejects with an error carrying `statusCode` when nothing can
     * be sent.
     */
    this.sendTestNotification = async (deviceId, content) => {
      const entry = await this.store.getById(deviceId);
      if (!entry) {
        return null;
      }
      if (this.problems.length > 0) {
        throw httpError(409, "web-push config is invalid");
      }
      if (entry.blocked === true) {
        throw httpError(409, "device is blocked");
      }

      const date = now();
      const { notification, sendOptions } = buildTestNotification(date, { ...content, url: this.clickUrl });
      const message = this.messageHistory.begin(notification, date);
      const outcome = await deliver({
        subscription: entry,
        notification,
        options: requestOptions(sendOptions, this.getVapidDetails()),
        subscriptionOptions: this.subscriptionOptions(),
        send,
        listFor: async (endpoint) => {
          const list = await this.listFor(message, endpoint);
          // Whoever asks on the page has it open: the message is in the list at
          // once, and there is nothing to count.
          return list && content ? { url: list.url } : list;
        },
      });
      // As in the send node: what fails on this machine goes to the log.
      const localCause = outcome.localProblem
        || (outcome.invalid ? `${outcome.result.error} (${outcome.result.endpointHost})` : undefined);
      if (localCause) {
        this.error(`test notification failed before sending: ${localCause}`);
      }

      if (outcome.result.ok) {
        await this.keepMessage(message, entry.endpoint);
      }
      this.messageHistory.withdraw(message, entry);
      let removed = false;
      if (outcome.expired) {
        removed = (await this.store.remove([entry.endpoint])) > 0;
      } else {
        await this.store.recordDeliveries([
          { endpoint: entry.endpoint, ok: outcome.result.ok, error: outcome.result.error },
        ]);
      }
      const answer = { ok: outcome.result.ok, endpointHost: outcome.result.endpointHost, removed };
      for (const key of ["statusCode", "error"]) {
        if (outcome.result[key] !== undefined) {
          answer[key] = outcome.result[key];
        }
      }
      return answer;
    };

    configNodes.add(this);
    this.on("close", (done) => {
      configNodes.delete(this);
      // Delivery times and messages wait for a write of their own. The node
      // that takes over reads the files, so they have to be in them by then.
      Promise.allSettled([this.store.close?.(), this.messageHistory.close()]).then(() => done());
    });
  }

  RED.nodes.registerType("web-push config", WebPushConfigNode, {
    credentials: {
      privateKey: { type: "password" },
    },
  });

  if (!RED.httpAdmin || typeof RED.httpAdmin.post !== "function") {
    return;
  }

  const needsPermission = (permission) => (RED.auth?.needsPermission
    ? RED.auth.needsPermission(permission)
    : (req, res, next) => next());

  // Editor helper: generates a fresh VAPID key pair. The editor stores the
  // private key as a credential when the flow is deployed.
  RED.httpAdmin.post("/web-push/vapid-keys", needsPermission("flows.write"), async (req, res) => {
    try {
      const keys = await createKeys();
      res.json({ publicKey: keys.publicKey, privateKey: keys.privateKey });
    } catch {
      res.status(500).json({ error: "key generation failed" });
    }
  });

  /** The running config node a route was called for, or null. */
  const configNodeOf = (req) => {
    const node = RED.nodes.getNode(req.params?.config);
    return node && configNodes.has(node) ? node : null;
  };

  const reportStoreError = (node, res, message) => (error) => {
    node.error(`subscription store: ${describeStoreError(error)}`);
    res.status(500).json({ error: message });
  };

  // The device list of the editor. It shows names, push service hosts and
  // times, never keys or endpoints.
  RED.httpAdmin.get(DEVICES_ROUTE, needsPermission("web-push.read"), async (req, res) => {
    const node = configNodeOf(req);
    if (!node) {
      res.status(404).json({ error: "config node not found" });
      return;
    }
    try {
      const devices = describeDevices(await node.store.list());
      res.set({ "Cache-Control": "no-store" });
      res.json({ devices, maxSubscriptions: node.maxSubscriptions });
    } catch (error) {
      reportStoreError(node, res, "subscription store could not be read")(error);
    }
  });

  // Changes one device. Like the POST routes of the subscribe page, this
  // only takes JSON that a page of this server sent. Node-RED 4.1.20 and 5
  // check where a request to the admin API comes from; 4.0 does not.
  RED.httpAdmin.post(DEVICE_ACTION_ROUTE, needsPermission("web-push.write"), async (req, res) => {
    if (isCrossSiteRequest(req)) {
      res.status(403).json({ error: "cross-site request rejected" });
      return;
    }
    if (!isJsonRequest(req)) {
      res.status(415).json({ error: "content type must be application/json" });
      return;
    }
    const node = configNodeOf(req);
    if (!node) {
      res.status(404).json({ error: "config node not found" });
      return;
    }
    const action = Object.hasOwn(DEVICE_ACTIONS, req.params.action) ? DEVICE_ACTIONS[req.params.action] : null;
    if (!action) {
      res.status(404).json({ error: "unknown action" });
      return;
    }
    const deviceId = req.params.device;
    if (typeof deviceId !== "string" || !ID_PATTERN.test(deviceId)) {
      res.status(404).json({ error: "device not found" });
      return;
    }

    try {
      const answer = await action(node, deviceId, await readJsonBody(req));
      if (answer) {
        res.json(answer);
      } else {
        res.status(404).json({ error: "device not found" });
      }
    } catch (error) {
      if (error.statusCode) {
        res.status(error.statusCode).json({ error: error.message });
      } else {
        reportStoreError(node, res, "subscription store could not be changed")(error);
      }
    }
  });
};
