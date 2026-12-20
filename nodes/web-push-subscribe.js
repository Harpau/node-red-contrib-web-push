"use strict";

const {
  APP_JS,
  ICON_SVG,
  renderIndexHtml,
  renderManifest,
  renderServiceWorker,
} = require("../lib/client-assets");
const { normalizeMountPath, readJsonBody, removeRoutes } = require("../lib/http-routes");
const { SubscriptionError, endpointHost, normalizeSubscription } = require("../lib/subscriptions");

const STATUS = Object.freeze({
  invalidConfig: Object.freeze({ fill: "red", shape: "ring", text: "invalid config" }),
  invalidPath: Object.freeze({ fill: "red", shape: "ring", text: "invalid path" }),
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  storeError: Object.freeze({ fill: "red", shape: "ring", text: "store error" }),
});

function sendText(res, contentType, body, extraHeaders = {}) {
  res.set({
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.send(body);
}

function sendJsonError(res, statusCode, message) {
  res.status(statusCode).json({ error: message });
}

module.exports = function registerWebPushSubscribeNode(RED) {
  function WebPushSubscribeNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.title = typeof config.title === "string" && config.title.trim() ? config.title.trim() : "Node-RED";
    node.language = config.language === "de" ? "de" : "en";
    node.mountPath = normalizeMountPath(config.path || "/web-push");
    node.pushConfig = RED.nodes.getNode(config.config);

    const setStatus = (status) => node.status({ ...status });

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

    const { publicKey } = node.pushConfig.getVapidDetails();
    const store = node.pushConfig.store;
    const base = node.mountPath;

    const updateCountStatus = async () => {
      try {
        const count = await store.count();
        setStatus({ fill: "green", shape: "dot", text: `${count} subscribed` });
      } catch {
        setStatus(STATUS.storeError);
      }
    };

    const indexHtml = renderIndexHtml({ title: node.title, language: node.language, publicKey });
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
        sendText(res, "text/html; charset=utf-8", indexHtml, {
          "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
      },
      app(req, res) {
        sendText(res, "text/javascript; charset=utf-8", APP_JS);
      },
      sw(req, res) {
        sendText(res, "text/javascript; charset=utf-8", serviceWorker);
      },
      manifest(req, res) {
        sendText(res, "application/manifest+json; charset=utf-8", manifest);
      },
      icon(req, res) {
        sendText(res, "image/svg+xml", ICON_SVG);
      },
      async subscribe(req, res) {
        try {
          const body = await readJsonBody(req);
          const input = body?.subscription;
          const subscription = normalizeSubscription(
            { ...input, name: body?.name, appUrl: body?.appUrl },
            node.pushConfig.subscriptionOptions(),
          );
          const replaces = typeof body?.replaces === "string" ? body.replaces : undefined;
          const result = await store.upsert(subscription, { replacesEndpoint: replaces });
          res.status(result === "added" ? 201 : 200).json({ ok: true });
          node.send({
            topic: result === "added" ? "subscribed" : "updated",
            payload: { name: subscription.name, endpointHost: endpointHost(subscription.endpoint) },
            subscription,
          });
          updateCountStatus();
        } catch (error) {
          if (error instanceof SubscriptionError) {
            sendJsonError(res, 400, error.message);
          } else if (error.statusCode) {
            sendJsonError(res, error.statusCode, error.message);
          } else if (error.message === "subscription limit reached") {
            sendJsonError(res, 507, error.message);
          } else {
            node.warn(`web-push subscribe failed: ${error.message}`);
            sendJsonError(res, 500, "subscription could not be stored");
          }
        }
      },
      async unsubscribe(req, res) {
        try {
          const body = await readJsonBody(req);
          if (typeof body?.endpoint !== "string") {
            sendJsonError(res, 400, "endpoint is missing");
            return;
          }
          const removed = await store.remove([body.endpoint]);
          res.json({ ok: true });
          if (removed > 0) {
            node.send({
              topic: "unsubscribed",
              payload: { endpointHost: endpointHost(body.endpoint) },
            });
          }
          updateCountStatus();
        } catch (error) {
          sendJsonError(res, error.statusCode || 500, error.statusCode ? error.message : "unsubscribe failed");
        }
      },
    };

    const http = RED.httpNode;
    http.get(`${base}/`, handlers.index);
    http.get(`${base}/app.js`, handlers.app);
    http.get(`${base}/sw.js`, handlers.sw);
    http.get(`${base}/manifest.webmanifest`, handlers.manifest);
    http.get(`${base}/icon.svg`, handlers.icon);
    http.post(`${base}/subscribe`, handlers.subscribe);
    http.post(`${base}/unsubscribe`, handlers.unsubscribe);

    updateCountStatus();

    node.on("close", (done) => {
      removeRoutes(http, Object.values(handlers));
      done();
    });
  }

  RED.nodes.registerType("web-push subscribe", WebPushSubscribeNode);
};
