"use strict";

const {
  APP_JS,
  ICON_SVG,
  PNG_ICONS,
  TEXTS,
  pickLanguage,
  renderIndexHtml,
  renderManifest,
  renderServiceWorker,
} = require("../lib/client-assets");
const {
  firstRoute,
  isAnsweredByEditor,
  isCrossSiteRequest,
  isJsonRequest,
  nodeMiddleware,
  normalizeMountPath,
  readJsonBody,
  removeRoutes,
} = require("../lib/http-routes");
const {
  DEFAULT_MAX_NEW_PER_HOUR,
  MIN_CODE_LENGTH,
  KeyedRateWindow,
  RegistrationGuard,
} = require("../lib/registration-guard");
const { describeStoreError } = require("../lib/subscription-store");
const { SubscriptionError, cleanDeviceName, endpointHost, normalizeSubscription } = require("../lib/subscriptions");

// What one device may ask of the page within five minutes. A test is a
// request to a push service, and a new name is a write of the store file.
const DEVICE_WINDOW_MS = 5 * 60 * 1000;
const TESTS_PER_DEVICE = 5;
const RENAMES_PER_DEVICE = 10;
// How often the log names a push service that is not allowed. Anyone who can
// open the page can cause that line.
const UNKNOWN_SERVICE_LOG_MS = 60 * 60 * 1000;

const STATUS = Object.freeze({
  codeLocked: Object.freeze({ fill: "yellow", shape: "ring", text: "registration paused: wrong codes" }),
  codeTooShort: Object.freeze({ fill: "red", shape: "ring", text: "registration code too short" }),
  invalidConfig: Object.freeze({ fill: "red", shape: "ring", text: "invalid config" }),
  invalidPath: Object.freeze({ fill: "red", shape: "ring", text: "invalid path" }),
  missingConfig: Object.freeze({ fill: "red", shape: "ring", text: "missing config" }),
  pathInUse: Object.freeze({ fill: "red", shape: "ring", text: "path already in use" }),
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

/** The answer to a device about its own entry: the name the store has for it. */
function deviceAnswer(entry) {
  return typeof entry.name === "string" && entry.name !== "" ? { ok: true, name: entry.name } : { ok: true };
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

module.exports = function registerWebPushSubscribeNode(RED, dependencies = {}) {
  // Milliseconds, for the limits that count requests over time.
  const clock = dependencies.now || (() => Date.now());

  // Each deploy can change who answers a path first: nodes come, go and
  // register their routes in a new order. One listener for all nodes of this
  // type, because an emitter warns about more than ten.
  const pathChecks = new Set();
  RED.events?.on("flows:started", () => pathChecks.forEach((check) => check()));
  // Which node a handler belongs to, to name it when it is in the way of another.
  const handlerOwners = new WeakMap();

  /** Names the node that added a route, as well as this can be told. */
  const describeRouteOwner = (route, method) => {
    const label = (type, { id, name }) => `the ${type} node ${name ? `"${name}" (${id})` : id}`;
    const own = route.stack.map((layer) => handlerOwners.get(layer.handle)).find(Boolean);
    if (own) {
      return label("web-push subscribe", own);
    }
    let httpIn;
    RED.nodes.eachNode((candidate) => {
      const url = String(candidate.url ?? "");
      if (candidate.type === "http in" && candidate.method === method && (url.startsWith("/") ? url : `/${url}`) === route.path) {
        httpIn ??= candidate;
      }
    });
    return httpIn ? label("http in", httpIn) : "another node";
  };

  function WebPushSubscribeNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.title = typeof config.title === "string" && config.title.trim() ? config.title.trim() : "Node-RED";
    // "auto" follows the browser of each device. Nodes saved before that
    // choice existed name a language, and anything else means English.
    node.language = config.language === "auto" || config.language === "de" ? config.language : "en";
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
    const history = node.pushConfig.messageHistory;
    const base = node.mountPath;
    const guard = new RegistrationGuard({ code: registrationCode, maxNewPerHour: node.maxNewPerHour, now: clock });
    const tests = new KeyedRateWindow({ limit: TESTS_PER_DEVICE, windowMs: DEVICE_WINDOW_MS, now: clock });
    const renames = new KeyedRateWindow({ limit: RENAMES_PER_DEVICE, windowMs: DEVICE_WINDOW_MS, now: clock });
    let lockTimer;
    let rateWarningQuietUntil = 0;
    let serviceWarningQuietUntil = 0;
    let reportedStoreError;
    // What answers in place of this page, as it was written to the log.
    let pathProblem;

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
      if (pathProblem) {
        setStatus(STATUS.pathInUse);
        return;
      }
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
      } else if (refused.reason === "rate-limited" && clock() >= rateWarningQuietUntil) {
        rateWarningQuietUntil = clock() + refused.retryAfterSeconds * 1000;
        node.warn(`limit of ${node.maxNewPerHour} new subscriptions per hour reached: further devices have to wait`);
      }
    };

    // The page in every language it has; a request gets one of them.
    const pages = Object.fromEntries(Object.keys(TEXTS).map((language) => [
      language,
      renderIndexHtml({ title: node.title, language, publicKey, codeRequired: guard.codeRequired, history: history.size > 0 }),
    ]));
    const languageOf = (req) => (node.language === "auto" ? pickLanguage(req.headers?.["accept-language"]) : node.language);
    const serviceWorker = renderServiceWorker({ publicKey });
    const manifest = renderManifest({ title: node.title });

    /** The entry with this endpoint, or undefined. The store keeps an endpoint the way the URL parser writes it. */
    const findEntry = async (endpoint) => {
      if (typeof endpoint !== "string" || !URL.canParse(endpoint)) {
        return undefined;
      }
      return store.get(new URL(endpoint).href);
    };

    /**
     * The entry of the device that a request names by its endpoint, or
     * undefined. Only the device and its push service know that address, so
     * it also shows that the request comes from the device.
     */
    const entryOf = async (body) => {
      const endpoint = body?.endpoint;
      if (typeof endpoint !== "string" || endpoint === "") {
        throw Object.assign(new Error("endpoint is missing"), { statusCode: 400 });
      }
      return findEntry(endpoint);
    };

    const noteUnknownService = (host) => {
      if (clock() >= serviceWarningQuietUntil) {
        serviceWarningQuietUntil = clock() + UNKNOWN_SERVICE_LOG_MS;
        node.warn(`refused a subscription of an unknown push service: ${host.slice(0, 100)}`);
      }
    };

    /** Answers a request that came too soon after the ones before it. Returns true when it did. */
    const refuseTooMany = (res, window, key) => {
      const waitMs = window.retryAfterMs(key);
      if (waitMs <= 0) {
        return false;
      }
      sendJsonError(res, 429, "too many requests, try again later", {
        reason: "too-many-requests",
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
      return true;
    };
    const sendNotRegistered = (res) => sendJsonError(res, 404, "device is not registered", { reason: "not-registered" });
    const sendBlocked = (res) => sendJsonError(res, 403, "device is blocked", { reason: "blocked" });

    /**
     * A handler for what a device does with its own messages.
     * `task(device, body)` gets what the history knows the device by, and
     * returns what the answer carries.
     */
    const aboutOwnMessages = (failure, task) => async (req, res) => {
      if (refuseForeignPost(req, res)) {
        return;
      }
      try {
        const body = await readJsonBody(req);
        const entry = await entryOf(body);
        if (!entry) {
          sendNotRegistered(res);
          return;
        }
        if (entry.blocked === true) {
          sendBlocked(res);
          return;
        }
        // The endpoint is also known to the push service, which must not
        // read the messages. So they are looked up by what the device
        // brings, a secret that it shares with this side only.
        const answer = await task({ keys: { auth: body.auth } }, body);
        res.set({ "Cache-Control": "no-store" });
        res.json({ ok: true, ...answer });
      } catch (error) {
        if (error.statusCode) {
          sendJsonError(res, error.statusCode, error.message);
        } else {
          reportStoreError(error);
          sendJsonError(res, 500, failure);
        }
      }
    };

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
        const headers = {
          "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'",
        };
        if (node.language === "auto") {
          // For caches between the device and this server: the answer
          // depends on the language the browser asks for.
          headers.Vary = "Accept-Language";
        }
        sendFile(res, "text/html; charset=utf-8", pages[languageOf(req)], headers);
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
          const replaces = (await findEntry(body?.replaces))?.endpoint;

          // A device the store already knows refreshes or replaces its entry
          // and proves that with its endpoint. Only new devices need the
          // registration code and count towards the hourly limit.
          const known = replaces !== undefined || await store.has(subscription.endpoint);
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
            sendBlocked(res);
            return;
          }
          // The name lets the page show how the device is listed here.
          res.status(result === "added" ? 201 : 200).json(deviceAnswer(stored));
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
            sendJsonError(res, 400, error.message, { reason: error.unknownHost && "unknown-push-service" });
            if (error.unknownHost) {
              noteUnknownService(error.unknownHost);
            }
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
          const entry = await entryOf(await readJsonBody(req));
          // A blocked entry stays, otherwise unsubscribing and subscribing
          // again would lift the block.
          const [removed] = entry ? await store.removeEntries([entry.endpoint], { unlessBlocked: true }) : [];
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
      // The page of a subscribed device changes the name it is listed under.
      async rename(req, res) {
        if (refuseForeignPost(req, res)) {
          return;
        }
        try {
          const body = await readJsonBody(req);
          if (typeof body?.name !== "string") {
            sendJsonError(res, 400, "name must be a string");
            return;
          }
          const entry = await entryOf(body);
          if (!entry) {
            sendNotRegistered(res);
            return;
          }
          // A blocked device keeps the name it had when it was blocked.
          if (entry.blocked === true) {
            sendBlocked(res);
            return;
          }
          // An empty name takes the name away.
          const name = cleanDeviceName(body.name);
          if (name === entry.name) {
            res.json(deviceAnswer(entry));
            return;
          }
          if (refuseTooMany(res, renames, entry.id)) {
            return;
          }
          renames.record(entry.id);
          const renamed = await store.rename(entry.id, name);
          if (!renamed) {
            sendNotRegistered(res);
            return;
          }
          res.json(deviceAnswer(renamed));
          node.send({
            topic: "updated",
            payload: eventPayload(renamed),
            subscription: storedSubscription(renamed),
          });
        } catch (error) {
          if (error.statusCode) {
            sendJsonError(res, error.statusCode, error.message);
          } else {
            reportStoreError(error);
            sendJsonError(res, 500, "name could not be stored");
          }
        }
      },
      // The page of a subscribed device shows the last messages it was sent.
      // It asks only while somebody looks at it, so from then on they are seen.
      // "badge" is left out where the number at the icon belongs to a flow.
      messages: aboutOwnMessages("messages could not be read", async (device) => {
        // In this order, a message that comes in between is not lost sight of.
        const badge = await history.markSeen(device);
        return { messages: await history.list(device), badge };
      }),
      // A message that was read can leave the list of the device. The answer is
      // the same where the device does not have it, so a wrong secret learns nothing.
      deleteMessage: aboutOwnMessages("message could not be deleted", async (device, { id }) => {
        if (typeof id !== "string" || id === "") {
          throw Object.assign(new Error("id is missing"), { statusCode: 400 });
        }
        await history.remove(device, id);
      }),
      // The page of a subscribed device asks for a notification to itself,
      // to show that the way to this device works.
      async test(req, res) {
        if (refuseForeignPost(req, res)) {
          return;
        }
        try {
          const entry = await entryOf(await readJsonBody(req));
          if (!entry) {
            sendNotRegistered(res);
            return;
          }
          if (entry.blocked === true) {
            sendBlocked(res);
            return;
          }
          if (refuseTooMany(res, tests, entry.id)) {
            return;
          }
          tests.record(entry.id);
          // The notification belongs to the page: its title, its language.
          const outcome = await node.pushConfig.sendTestNotification(entry.id, {
            title: node.title,
            text: TEXTS[languageOf(req)].testBody,
          });
          if (!outcome) {
            sendNotRegistered(res);
          } else if (outcome.ok) {
            res.json({ ok: true });
          } else if (outcome.removed) {
            // The push service has given the subscription up, and the config
            // node removed the entry. Flows hear of that like of any device
            // that is gone.
            sendJsonError(res, 410, "subscription has expired", { reason: "expired" });
            node.send({
              topic: "unsubscribed",
              payload: eventPayload(entry),
              subscription: storedSubscription(entry),
            });
          } else {
            sendJsonError(res, 502, outcome.error || "test notification failed");
          }
        } catch (error) {
          if (error.statusCode) {
            sendJsonError(res, error.statusCode, error.message);
          } else {
            reportStoreError(error);
            sendJsonError(res, 500, "test notification failed");
          }
        }
      },
    };

    const http = RED.httpNode;
    const routes = [
      { method: "get", path: `${base}/`, handler: handlers.index },
      { method: "get", path: `${base}/app.js`, handler: handlers.app },
      { method: "get", path: `${base}/sw.js`, handler: handlers.sw },
      { method: "get", path: `${base}/manifest.webmanifest`, handler: handlers.manifest },
      { method: "get", path: `${base}/icon.svg`, handler: handlers.icon },
      ...Object.entries(PNG_ICONS).map(([file, data]) => ({
        method: "get",
        path: `${base}/${file}`,
        handler: (req, res) => sendFile(res, "image/png", data),
      })),
      { method: "post", path: `${base}/subscribe`, handler: handlers.subscribe },
      { method: "post", path: `${base}/unsubscribe`, handler: handlers.unsubscribe },
      { method: "post", path: `${base}/rename`, handler: handlers.rename },
      { method: "post", path: `${base}/messages`, handler: handlers.messages },
      { method: "post", path: `${base}/delete-message`, handler: handlers.deleteMessage },
      { method: "post", path: `${base}/test`, handler: handlers.test },
    ];
    const ownHandlers = routes.map((route) => route.handler);
    ownHandlers.forEach((handler) => handlerOwners.set(handler, node));
    // Routes added straight to RED.httpNode bypass httpNodeMiddleware, so it
    // is applied here the same way the HTTP In node does.
    const middleware = nodeMiddleware(RED.settings);
    const addRoutes = () => routes.forEach(({ method, path, handler }) => http[method](path, ...middleware, handler));

    /** Says who answers in place of this page, or returns undefined. */
    const findPathProblem = () => {
      if (routes.some(({ method, path }) => isAnsweredByEditor(RED, method, path))) {
        return `path ${base} belongs to the Node-RED editor`;
      }
      for (const { method, path, handler } of routes) {
        const first = firstRoute(http, method, path);
        if (!first.stack.some((layer) => layer.handle === handler)) {
          return `path ${path} is already in use by ${describeRouteOwner(first, method)}`;
        }
      }
      return undefined;
    };
    const checkPath = () => {
      // An HTTP In node that closes takes every route of its path with it,
      // also one of this node.
      if (routes.some(({ method, path }) => !firstRoute(http, method, path))) {
        removeRoutes(http, ownHandlers);
        addRoutes();
      }
      const problem = findPathProblem();
      if (problem && problem !== pathProblem) {
        node.error(`${problem}, which answers first: choose another path for this page`);
      }
      pathProblem = problem;
      updateCountStatus();
    };

    addRoutes();
    // An app that does not show its routes cannot be asked who answers.
    if (firstRoute(http, "get", `${base}/`)) {
      pathChecks.add(checkPath);
    }
    updateCountStatus();
    // The status follows the store: this node changes it, and so do the
    // device list of the editor, the devices node and the send node.
    const stopListening = store.onChange(() => updateCountStatus());

    node.on("close", (done) => {
      closed = true;
      pathChecks.delete(checkPath);
      stopListening();
      clearTimeout(lockTimer);
      removeRoutes(http, ownHandlers);
      done();
    });
  }

  RED.nodes.registerType("web-push subscribe", WebPushSubscribeNode, {
    credentials: {
      code: { type: "text" },
    },
  });
};
