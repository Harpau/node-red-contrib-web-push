"use strict";

const {
  DeviceSelectionError,
  describeDevices,
  parseDeviceSelection,
  selectEntries,
} = require("../lib/devices");
const { logTime } = require("../lib/log-time");
const { describeStoreError } = require("../lib/subscription-store");

const ACTIONS = Object.freeze(["list", "remove", "block", "unblock"]);
const DONE_WORDS = Object.freeze({ remove: "removed", block: "blocked", unblock: "unblocked" });

const STATUS = Object.freeze({
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  ready: Object.freeze({ fill: "green", shape: "dot", text: "ready" }),
});

module.exports = function registerWebPushDevicesNode(RED, dependencies = {}) {
  const now = dependencies.now || (() => new Date());

  function WebPushDevicesNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    // "msg" leaves the choice to msg.action.
    node.action = ACTIONS.includes(config.action) || config.action === "msg" ? config.action : "list";
    node.pushConfig = RED.nodes.getNode(config.config);

    const setStatus = (status) => node.status({ ...status });
    // Like the send node: the outcome of the last message and when it was.
    const setResultStatus = (fill, shape, text) => setStatus({ fill, shape, text: `${text} at ${logTime(now())}` });

    setStatus(node.pushConfig ? STATUS.ready : STATUS.missingConfig);

    node.on("input", async (msg, nodeSend, done) => {
      const forward = nodeSend || ((message) => node.send(message));
      // An error ends the message; a Catch node can pick it up.
      const fail = (text, statusText = text) => {
        if (node.pushConfig) {
          setResultStatus("red", "ring", statusText);
        }
        if (done) {
          done(text);
        } else {
          node.error(text, msg);
        }
      };

      if (!node.pushConfig) {
        fail("web-push config is missing");
        return;
      }
      const action = node.action === "msg" ? msg.action : node.action;
      if (!ACTIONS.includes(action)) {
        fail(`msg.action must be ${ACTIONS.slice(0, -1).join(", ")} or ${ACTIONS.at(-1)}`);
        return;
      }

      const store = node.pushConfig.store;
      try {
        if (action === "list") {
          const devices = describeDevices(await store.list());
          msg.payload = devices;
          msg.webPush = { action };
          setResultStatus("green", "dot", `${devices.length} ${devices.length === 1 ? "device" : "devices"}`);
        } else {
          // Never "all devices" by default: a change needs its devices named.
          if (msg.devices === undefined || msg.devices === null) {
            throw new DeviceSelectionError("msg.devices is missing");
          }
          const selectors = parseDeviceSelection(msg.devices, "msg.devices");
          const { matched, unknown } = selectEntries(await store.list(), selectors);
          const ids = matched.map((entry) => entry.id);
          const changed = action === "remove"
            ? await store.removeByIds(ids)
            : await store.setBlocked(ids, action === "block");
          msg.payload = describeDevices(changed);
          msg.webPush = { action, unknown };
          const unknownText = unknown.length > 0 ? `, unknown ${unknown.length}` : "";
          setResultStatus(
            unknown.length > 0 || changed.length === 0 ? "yellow" : "green",
            "dot",
            `${DONE_WORDS[action]} ${changed.length}${unknownText}`,
          );
        }
      } catch (error) {
        if (error instanceof DeviceSelectionError) {
          fail(error.message);
        } else {
          fail(`subscription store: ${describeStoreError(error)}`, "store error");
        }
        return;
      }

      forward(msg);
      done?.();
    });
  }

  RED.nodes.registerType("web-push devices", WebPushDevicesNode);
};
