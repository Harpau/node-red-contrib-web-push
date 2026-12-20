"use strict";

const os = require("node:os");
const path = require("node:path");

const { generateVapidKeys } = require("../lib/push-client");
const { SubscriptionStore, defaultStorePath } = require("../lib/subscription-store");
const { validateVapidDetails } = require("../lib/vapid");

// Small on purpose: the subscribe page may be reachable by strangers, and
// every stored subscription receives the notifications sent to all.
const DEFAULT_MAX_SUBSCRIPTIONS = 20;

function resolveUserDir(RED) {
  return RED.settings?.userDir || path.join(os.homedir(), ".node-red");
}

module.exports = function registerWebPushConfigNode(RED, dependencies = {}) {
  const createKeys = dependencies.generateVapidKeys || generateVapidKeys;

  function WebPushConfigNode(config) {
    RED.nodes.createNode(this, config);

    const credentials = this.credentials || {};
    const maxSubscriptions = Number.parseInt(config.maxSubscriptions, 10);

    this.name = config.name;
    this.subject = typeof config.subject === "string" ? config.subject.trim() : "";
    this.publicKey = typeof config.publicKey === "string" ? config.publicKey.trim() : "";
    this.allowAnyEndpoint = config.allowAnyEndpoint === true;
    this.maxSubscriptions = Number.isInteger(maxSubscriptions) && maxSubscriptions > 0
      ? maxSubscriptions
      : DEFAULT_MAX_SUBSCRIPTIONS;

    const privateKey = typeof credentials.privateKey === "string" ? credentials.privateKey.trim() : "";
    this.problems = validateVapidDetails({ subject: this.subject, publicKey: this.publicKey, privateKey });

    // Kept in a closure so it never appears on the node object, in logs or in errors.
    this.getVapidDetails = () => ({ subject: this.subject, publicKey: this.publicKey, privateKey });

    this.store = dependencies.store || new SubscriptionStore({
      filePath: defaultStorePath(resolveUserDir(RED), this.id),
      maxSubscriptions: this.maxSubscriptions,
    });

    this.subscriptionOptions = () => ({ allowAnyEndpoint: this.allowAnyEndpoint });
  }

  RED.nodes.registerType("web-push config", WebPushConfigNode, {
    credentials: {
      privateKey: { type: "password" },
    },
  });

  // Editor helper: generates a fresh VAPID key pair. The editor stores the
  // private key as a credential when the flow is deployed.
  if (RED.httpAdmin && typeof RED.httpAdmin.post === "function") {
    const permission = RED.auth?.needsPermission
      ? RED.auth.needsPermission("flows.write")
      : (req, res, next) => next();

    RED.httpAdmin.post("/web-push/vapid-keys", permission, async (req, res) => {
      try {
        const keys = await createKeys();
        res.json({ publicKey: keys.publicKey, privateKey: keys.privateKey });
      } catch {
        res.status(500).json({ error: "key generation failed" });
      }
    });
  }
};
