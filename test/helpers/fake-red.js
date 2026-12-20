"use strict";

const { EventEmitter } = require("node:events");

function createFakeHttp() {
  const routes = [];
  // Like Express: the last callback is the handler, the ones before it are
  // middleware, and arrays of callbacks are flattened.
  const register = (method) => (path, ...callbacks) => {
    const chain = callbacks.flat(Infinity);
    routes.push({ method, path, handler: chain.at(-1), chain });
    app._router.stack.push({ route: { path, stack: chain.map((handle) => ({ handle })) } });
  };
  const findRoute = (method, path) => routes.find((route) => route.method === method && route.path === path
    && app._router.stack.some((layer) => layer.route.stack.at(-1).handle === route.handler));
  const app = {
    _router: { stack: [] },
    get: register("GET"),
    post: register("POST"),
    /** The handler of a route that is still registered, without its middleware. */
    find(method, path) {
      return findRoute(method, path)?.handler;
    },
    /** All callbacks of a route that is still registered, middleware first. */
    chain(method, path) {
      return findRoute(method, path)?.chain;
    },
  };
  return app;
}

function createFakeRed({ nodes = {}, settings = {} } = {}) {
  const registeredTypes = new Map();
  const typeOptions = new Map();
  const httpNode = createFakeHttp();
  const httpAdmin = createFakeHttp();

  const RED = {
    settings,
    httpNode,
    httpAdmin,
    auth: { needsPermission: () => (req, res, next) => next() },
    nodes: {
      createNode(node, config) {
        node.id = config.id;
        node.credentials = config.credentials;
        node.handlers = new Map();
        node.on = (event, handler) => node.handlers.set(event, handler);
        node.sent = [];
        node.send = (message) => node.sent.push(message);
        node.statusCalls = [];
        node.status = (status) => node.statusCalls.push(status);
        node.errors = [];
        node.error = (error) => node.errors.push(error);
        node.warnings = [];
        node.warn = (warning) => node.warnings.push(warning);
      },
      getNode(id) {
        return nodes[id] || null;
      },
      registerType(type, constructor, options) {
        registeredTypes.set(type, constructor);
        typeOptions.set(type, options);
      },
    },
  };

  return { RED, registeredTypes, typeOptions };
}

function createFakeResponse() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    redirectedTo: undefined,
    status(code) { res.statusCode = code; return res; },
    set(headers) { Object.assign(res.headers, headers); return res; },
    send(body) { res.body = body; return res; },
    json(body) { res.body = body; return res; },
    redirect(code, location) { res.statusCode = code; res.redirectedTo = location; return res; },
  };
  return res;
}

const JSON_HEADERS = Object.freeze({ "content-type": "application/json" });

/** A request whose body was already parsed, as behind the Node-RED editor API. */
function createJsonRequest(body, headers = {}) {
  return { body, _body: true, headers: { ...JSON_HEADERS, ...headers } };
}

/** A request that still has to be read from the stream. */
function createStreamRequest(rawBody, extra = {}) {
  const req = new EventEmitter();
  Object.assign(req, { headers: { ...JSON_HEADERS } }, extra);
  req.destroyed = false;
  req.destroy = () => { req.destroyed = true; };
  setImmediate(() => {
    if (rawBody !== undefined) req.emit("data", Buffer.from(rawBody));
    req.emit("end");
  });
  return req;
}

module.exports = {
  createFakeRed,
  createFakeResponse,
  createJsonRequest,
  createStreamRequest,
};
