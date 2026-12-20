"use strict";

const {
  APP_JS,
  ICON_SVG,
  PNG_ICONS,
  renderIndexHtml,
  renderManifest,
  renderServiceWorker,
} = require("../lib/client-assets");
const {
  isCrossSiteRequest,
  isJsonRequest,
  nodeMiddleware,
  normalizeMountPath,
  readJsonBody,
  removeRoutes,
} = require("../lib/http-routes");
const { DEFAULT_MAX_NEW_PER_HOUR, MIN_CODE_LENGTH, RegistrationGuard } = require("../lib/registration-guard");
const { describeStoreError } = require("../lib/subscription-store");
const { SubscriptionError, endpointHost, normalizeSubscription } = require("../lib/subscriptions");

const STATUS = Object.freeze({
  codeLocked: Object.freeze({ fill: "yellow", shape: "ring", text: "registration paused: wrong codes" }),
  codeTooShort: Object.freeze({ fill: "red", shape: "ring", text: "registration code too short" }),
  invalidConfig: Object.freeze({ fill: "red", shape: "ring", text: "invalid config" }),
  invalidPath: Object.freeze({ fill: "red", shape: "ring", text: "invalid path" }),
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  storeError: Object.freeze({ fill: "red", shape: "ring", text: "store error" }),
});

function parseMaxNewPerHour(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_NEW_PER_HOUR;
}

function sendFile(res, contentType, body, extraHeaders = {}) {
  res.set({
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.send(body);
}

/** What a flow gets as msg.subscription: the stored entry as a device sent it. */
function storedSubscription(entry) {
  const subscription = { endpoint: entry.endpoint, keys: entry.keys };
  for (const key of ["name", "appUrl"]) {
    if (typeof entry[key] === "string") {
      subscription[key] = entry[key];
    }
  }
  return subscription;
}

/** msg.payload of an event: enough to tell which device it is, without its endpoint. */
function eventPayload(entry) {
  return { name: entry.name, endpointHost: endpointHost(entry.endpoint), id: entry.id };
}

function sendJsonError(res, statusCode, message, { reason, retryAfterSeconds } = {}) {
  if (retryAfterSeconds) {
    res.set({ "Retry-After": String(retryAfterSeconds) });
  }
  res.status(statusCode).json(reason ? { error: message, reason } : { error: message });
}

/**
 * The POST routes change the store, so they only take JSON that the page
 * itself sent. HTML forms and other "simple" requests, which a foreign page
 * can send without asking, never carry that content type.
 */
function refuseForeignPost(req, res) {
  if (isCrossSiteRequest(req)) {
    sendJsonError(res, 403, "cross-site request rejected");
    return true;
  }
  if (!isJsonRequest(req)) {
    sendJsonError(res, 415, "content type must be application/json");
    return true;
  }
  return false;
}

module.exports = function registerWebPushSubscribeNode(RED) {
  function WebPushSubscribeNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.title = typeof config.title === "string" && config.title.trim() ? config.title.trim() : "Node-RED";
    node.language = config.language === "de" ? "de" : "en";
    node.mountPath = normalizeMountPath(config.path || "/web-push");
    node.maxNewPerHour = parseMaxNewPerHour(config.maxNewPerHour);
    node.pushConfig = RED.nodes.getNode(config.config);

    // Kept in a closure so it never appears on the node object, in logs or in errors.
    const registrationCode = typeof node.credentials?.code === "string" ? node.credentials.code.trim() : "";

    let closed = false;
    const setStatus = (status) => {
      // A request that ends after the node was closed must not write into
      // the status of the node that took its place.
      if (!closed) {
        node.status({ ...status });
      }
    };

    if (!node.pushConfig) {
      setStatus(STATUS.missingConfig);
      return;
    }
    if (node.pushConfig.problems.length > 0) {
      setStatus(STATUS.invalidConfig);
      node.error(`web-push config: ${node.pushConfig.problems.join("; ")}`);
      return;
    }
    if (!node.mountPath) {
      setStatus(STATUS.invalidPath);
      return;
    }
    if (registrationCode !== "" && registrationCode.length < MIN_CODE_LENGTH) {
      setStatus(STATUS.codeTooShort);
      node.error(`registration code needs at least ${MIN_CODE_LENGTH} characters`);
      return;
    }

    const { publicKey } = node.pushConfig.getVapidDetails();
    const store = node.pushConfig.store;
    const base = node.mountPath;
    const guard = new RegistrationGuard({ code: registrationCode, maxNewPerHour: node.maxNewPerHour });
    let lockTimer;
    let rateWarningQuietUntil = 0;
    let reportedStoreError;

    const reportStoreError = (error) => {
      setStatus(STATUS.storeError);
      // Every request runs into the same failure, so it is logged only once.
      const text = describeStoreError(error);
      if (text !== reportedStoreError) {
        reportedStoreError = text;
        node.error(`subscription store: ${text}`);
      }
    };

    const updateCountStatus = async () => {
      let counts;
      try {
        counts = await store.counts();
      } catch (error) {
        reportStoreError(error);
        return;
      }
      reportedStoreError = undefined;
      if (guard.codeLockMs() > 0) {
        setStatus(STATUS.codeLocked);
        return;
      }
      const parts = [`${counts.total - counts.blocked} subscribed`];
      if (counts.blocked > 0) {
        parts.push(`${counts.blocked} blocked`);
      }
      if (guard.codeRequired) {
        parts.push("code required");
      }
      setStatus({ fill: "green", shape: "dot", text: parts.join(", ") });
    };

    const noteRefusal = (refused) => {
      if (refused.lockStarted) {
        const lockMs = guard.codeLockMs();
        node.warn(`too many wrong registration codes: new devices cannot register for ${Math.ceil(lockMs / 60000)} min`);
        setStatus(STATUS.codeLocked);
        clearTimeout(lockTimer);
        lockTimer = setTimeout(updateCountStatus, lockMs + 1000);
        lockTimer.unref?.();
      } else if (refused.reason === "rate-limited" && Date.now() >= rateWarningQuietUntil) {
        rateWarningQuietUntil = Date.now() + refused.retryAfterSeconds * 1000;
        node.warn(`limit of ${node.maxNewPerHour} new subscriptions per hour reached: further devices have to wait`);
      }
    };

    const indexHtml = renderIndexHtml({
      title: node.title,
      language: node.language,
      publicKey,
      codeRequired: guard.codeRequired,
    });
    const serviceWorker = renderServiceWorker({ publicKey });
    const manifest = renderManifest({ title: node.title });

    const handlers = {
      index(req, res) {
        // Express matches "/path" and "/path/" alike (non-strict routing).
        // The app uses relative URLs, so it must be served below "/path/".
        const requestPath = (req.originalUrl || "").split("?")[0];
        if (requestPath && !requestPath.endsWith("/")) {
          res.redirect(301, `${requestPath}/`);
          return;
        }
        // Images may also be data URLs: the home screen icon for iOS is part
        // of the page, and without "data:" the policy would refuse it.
        sendFile(res, "text/html; charset=utf-8", indexHtml, {
          "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
      },
      app(req, res) {
        sendFile(res, "text/javascript; charset=utf-8", APP_JS);
      },
      sw(req, res) {
        sendFile(res, "text/javascript; charset=utf-8", serviceWorker);
      },
      manifest(req, res) {
        sendFile(res, "application/manifest+json; charset=utf-8", manifest);
      },
      icon(req, res) {
        sendFile(res, "image/svg+xml", ICON_SVG);
      },
      async subscribe(req, res) {
        if (refuseForeignPost(req, res)) {
          return;
        }
        try {
          const body = await readJsonBody(req);
          const input = body?.subscription;
          const subscription = normalizeSubscription(
            { ...input, name: body?.name, appUrl: body?.appUrl },
            node.pushConfig.subscriptionOptions(),
          );
          const replaces = typeof body?.replaces === "string" ? body.replaces : undefined;

          // A device the store already knows refreshes or replaces its entry
          // and proves that with its endpoint. Only new devices need the
          // registration code and count towards the hourly limit.
          const known = await store.has(subscription.endpoint)
            || (replaces !== undefined && await store.has(replaces));
          if (!known) {
            const refused = guard.check(body?.code);
            if (refused) {
              sendJsonError(res, refused.statusCode, refused.message, refused);
              noteRefusal(refused);
              return;
            }
          }

          // `stored` also holds what this request did not bring, such as the
          // device name on a refresh. The store tells its listeners about
          // the change, and with that the status below follows.
          const { result, entry: stored, replaced } = await store.upsertEntry(subscription, { replacesEndpoint: replaces });
          if (result === "added") {
            guard.recordRegistration();
          }
          if (stored.blocked === true) {
            // The entry was still brought up to date, so that the block
            // follows a renewed subscription. The device learns that
            // nothing will arrive, and no flow hears of the visit.
            sendJsonError(res, 403, "device is blocked", { reason: "blocked" });
            return;
          }
          res.status(result === "added" ? 201 : 200).json({ ok: true });
          const event = {
            topic: result === "added" ? "subscribed" : "updated",
            payload: eventPayload(stored),
            subscription: storedSubscription(stored),
          };
          if (replaced) {
            // For flows that keep their own list: the entry to replace.
            event.replaces = replaces;
          }
          node.send(event);
        } catch (error) {
          if (error instanceof SubscriptionError) {
            sendJsonError(res, 400, error.message);
          } else if (error.statusCode) {
            sendJsonError(res, error.statusCode, error.message);
          } else if (error.message === "subscription limit reached") {
            sendJsonError(res, 507, error.message);
          } else {
            reportStoreError(error);
            sendJsonError(res, 500, "subscription could not be stored");
          }
        }
      },
      async unsubscribe(req, res) {
        if (refuseForeignPost(req, res)) {
          return;
        }
        try {
          const body = await readJsonBody(req);
          if (typeof body?.endpoint !== "string") {
            sendJsonError(res, 400, "endpoint is missing");
            return;
          }
          // A blocked entry stays, otherwise unsubscribing and subscribing
          // again would lift the block.
          const [removed] = await store.removeEntries([body.endpoint], { unlessBlocked: true });
          res.json({ ok: true });
          if (removed) {
            node.send({
              topic: "unsubscribed",
              payload: eventPayload(removed),
              subscription: storedSubscription(removed),
            });
          } else {
            // Nothing changed, so the store told nobody. The status still
            // has to leave "store error" once the store answers again.
            updateCountStatus();
          }
        } catch (error) {
          if (error.statusCode) {
            sendJsonError(res, error.statusCode, error.message);
          } else {
            reportStoreError(error);
            sendJsonError(res, 500, "unsubscribe failed");
          }
        }
      },
    };

    // Routes added straight to RED.httpNode bypass httpNodeMiddleware, so it
    // is applied here the same way the HTTP In node does.
    const http = RED.httpNode;
    const middleware = nodeMiddleware(RED.settings);
    http.get(`${base}/`, ...middleware, handlers.index);
    http.get(`${base}/app.js`, ...middleware, handlers.app);
    http.get(`${base}/sw.js`, ...middleware, handlers.sw);
    http.get(`${base}/manifest.webmanifest`, ...middleware, handlers.manifest);
    http.get(`${base}/icon.svg`, ...middleware, handlers.icon);
    // The handlers of the PNG icons join the others, so that closing the node
    // removes their routes as well.
    for (const [file, data] of Object.entries(PNG_ICONS)) {
      handlers[file] = (req, res) => sendFile(res, "image/png", data);
      http.get(`${base}/${file}`, ...middleware, handlers[file]);
    }
    http.post(`${base}/subscribe`, ...middleware, handlers.subscribe);
    http.post(`${base}/unsubscribe`, ...middleware, handlers.unsubscribe);

    updateCountStatus();
    // The status follows the store: this node changes it, and so do the
    // device list of the editor, the devices node and the send node.
    const stopListening = store.onChange(() => updateCountStatus());

    node.on("close", (done) => {
      closed = true;
      stopListening();
      clearTimeout(lockTimer);
      removeRoutes(http, Object.values(handlers));
      done();
    });
  }

  RED.nodes.registerType("web-push subscribe", WebPushSubscribeNode, {
    credentials: {
      code: { type: "text" },
    },
  });
};
