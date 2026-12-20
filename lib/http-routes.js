"use strict";

const MAX_BODY_BYTES = 8192;
const PATH_PATTERN = /^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

function normalizeMountPath(value) {
  const trimmed = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return PATH_PATTERN.test(withSlash) ? withSlash : null;
}

/** Reads a small JSON body, also when an upstream body parser already did. */
function readJsonBody(req) {
  if (req.body !== undefined && typeof req.body === "object" && req.body !== null && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === "string" || Buffer.isBuffer(req.body)) {
    return Promise.resolve().then(() => JSON.parse(String(req.body)));
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("request body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch {
        reject(Object.assign(new Error("request body is not valid JSON"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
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
  normalizeMountPath,
  readJsonBody,
  removeRoutes,
};
