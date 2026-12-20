"use strict";

const MAX_BODY_BYTES = 8192;
// After an oversized body was refused the rest is read and dropped, so the
// client can receive the 413 response. Beyond this size the connection is cut.
const MAX_DISCARDED_BYTES = 1024 * 1024;
const PATH_PATTERN = /^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

function normalizeMountPath(value) {
  const trimmed = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return PATH_PATTERN.test(withSlash) ? withSlash : null;
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function tooLarge() {
  return httpError(413, "request body too large");
}

function parseJson(text) {
  try {
    return JSON.parse(text || "null");
  } catch {
    throw httpError(400, "request body is not valid JSON");
  }
}

/**
 * True when an upstream body parser already read the body. By default the
 * Node-RED editor API shares its root path with the HTTP nodes, so its JSON
 * parser sees these requests first.
 */
function hasParsedBody(req) {
  const { body } = req;
  if (body === null || typeof body !== "object" || Buffer.isBuffer(body)) {
    return false;
  }
  return req._body === true || Object.keys(body).length > 0 || typeof req.on !== "function";
}

function discardBody(req) {
  let discarded = 0;
  req.on("data", (chunk) => {
    discarded += chunk.length;
    if (discarded > MAX_DISCARDED_BYTES && typeof req.destroy === "function") {
      req.destroy();
    }
  });
  if (typeof req.resume === "function") {
    req.resume();
  }
}

/**
 * Reads a small JSON body, also when an upstream body parser already did.
 * Rejects with an error carrying `statusCode` 400 or 413.
 */
function readJsonBody(req) {
  const { body } = req;

  if (typeof body === "string" || Buffer.isBuffer(body)) {
    return Promise.resolve().then(() => {
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        throw tooLarge();
      }
      return parseJson(String(body));
    });
  }

  if (hasParsedBody(req)) {
    return Promise.resolve().then(() => {
      // The upstream parser allows far larger bodies than this app needs.
      // Content-Length settles the common case; the parsed size also covers
      // chunked and compressed requests.
      const declared = Number.parseInt(req.headers?.["content-length"], 10);
      if (declared > MAX_BODY_BYTES || Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) {
        throw tooLarge();
      }
      return body;
    });
  }

  if (req.readableEnded === true) {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.removeListener("data", onData);
        req.removeListener("end", onEnd);
        discardBody(req);
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      try {
        resolve(parseJson(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", reject);
  });
}

/** True for `Content-Type: application/json`, with or without parameters. */
function isJsonRequest(req) {
  const value = req.headers?.["content-type"];
  return typeof value === "string" && value.split(";")[0].trim().toLowerCase() === "application/json";
}

function forwardedHosts(header) {
  const hosts = [];
  for (const element of header.split(",")) {
    for (const pair of element.split(";")) {
      const separator = pair.indexOf("=");
      if (separator !== -1 && pair.slice(0, separator).trim().toLowerCase() === "host") {
        hosts.push(pair.slice(separator + 1).trim().replace(/^"(.*)"$/, "$1"));
      }
    }
  }
  return hosts;
}

/** Hosts under which this request reached the server, directly or through proxies. */
function requestHosts(headers) {
  const hosts = [headers.host];
  if (typeof headers["x-forwarded-host"] === "string") {
    hosts.push(...headers["x-forwarded-host"].split(","));
  }
  if (typeof headers.forwarded === "string") {
    hosts.push(...forwardedHosts(headers.forwarded));
  }
  return hosts
    .filter((host) => typeof host === "string")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * True when a browser sent the request on behalf of another site. Requests
 * without browser headers (scripts, command line tools) are not cross-site:
 * they carry no ambient authority of a user.
 *
 * Current browsers state the relation in Sec-Fetch-Site. For older ones the
 * Origin header is compared with the hosts of the request, the same way the
 * Node-RED editor API does it. A page cannot set any of these headers for a
 * request to another origin.
 */
function isCrossSiteRequest(req) {
  const headers = req.headers || {};
  const site = headers["sec-fetch-site"];
  if (typeof site === "string" && site !== "") {
    return site.trim().toLowerCase() !== "same-origin";
  }

  const { origin } = headers;
  if (typeof origin !== "string" || origin === "") {
    return false;
  }
  let originHost;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return true; // opaque origin such as "null"
  }
  return !requestHosts(headers).includes(originHost);
}

/** Middleware of the httpNodeMiddleware setting, as the HTTP In node applies it. */
function nodeMiddleware(settings) {
  const middleware = settings?.httpNodeMiddleware;
  if (typeof middleware === "function") {
    return [middleware];
  }
  if (Array.isArray(middleware)) {
    return middleware.flat(Infinity).filter((entry) => typeof entry === "function");
  }
  return [];
}

/** Removes the route handlers registered by one node (Express 4 and 5). */
function removeRoutes(app, handlers) {
  const router = app?._router || app?.router;
  if (!router || !Array.isArray(router.stack)) {
    return;
  }
  const handlerSet = new Set(handlers);
  router.stack = router.stack.filter((layer) => {
    const routeLayers = layer.route?.stack || [];
    return !routeLayers.some((routeLayer) => handlerSet.has(routeLayer.handle));
  });
}

module.exports = {
  MAX_BODY_BYTES,
  isCrossSiteRequest,
  isJsonRequest,
  nodeMiddleware,
  normalizeMountPath,
  readJsonBody,
  removeRoutes,
};
