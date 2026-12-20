"use strict";

// web-push 4.x is an ES module. A dynamic import works on every supported
// Node.js line and keeps this package CommonJS like the other Node-RED nodes.
let webPushModulePromise;

function loadWebPush() {
  if (!webPushModulePromise) {
    webPushModulePromise = import("web-push");
  }
  return webPushModulePromise;
}

async function generateVapidKeys() {
  const webPush = await loadWebPush();
  return webPush.generateVAPIDKeys();
}

/**
 * Sends one encrypted push message.
 * Resolves with { statusCode } and rejects with an error that may carry statusCode.
 */
async function sendPush(subscription, payload, options) {
  const webPush = await loadWebPush();
  const response = await webPush.sendNotification(subscription, payload, options);
  return { statusCode: response.statusCode };
}

module.exports = {
  generateVapidKeys,
  sendPush,
};
