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

/**
 * A push message failed on this machine, before any request went out. The
 * original error is kept as `cause`.
 */
class LocalSendError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = "LocalSendError";
    this.local = true;
  }
}

async function generateVapidKeys() {
  const webPush = await loadWebPush();
  return webPush.generateVAPIDKeys();
}

/** The error that preparing the request raises on its own, or null. */
function preparationError(webPush, subscription, payload, options) {
  try {
    webPush.generateRequestDetails(subscription, payload, options);
    return null;
  } catch (error) {
    return error;
  }
}

/**
 * Sends one encrypted push message.
 * Resolves with { statusCode }. Rejects with the error of the push library,
 * which carries `statusCode` when the push service answered, or with a
 * LocalSendError when the message never left this machine.
 */
async function sendPush(subscription, payload, options, dependencies = {}) {
  let webPush;
  try {
    webPush = await (dependencies.loadWebPush || loadWebPush)();
  } catch (error) {
    throw new LocalSendError("web-push library could not be loaded", error);
  }

  try {
    const response = await webPush.sendNotification(subscription, payload, options);
    return { statusCode: response.statusCode };
  } catch (error) {
    // The library reports its own checks, the encryption and the network
    // with the same kind of error. Preparing the request once more tells
    // them apart: if that fails as well, nothing was sent.
    if (typeof error?.statusCode !== "number") {
      const cause = preparationError(webPush, subscription, payload, options);
      if (cause) {
        throw new LocalSendError("push message could not be prepared", cause);
      }
    }
    throw error;
  }
}

module.exports = {
  LocalSendError,
  generateVapidKeys,
  sendPush,
};
