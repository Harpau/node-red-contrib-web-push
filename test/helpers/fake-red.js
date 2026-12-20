"use strict";

const { EventEmitter } = require("node:events");

function createFakeHttp() {
  const routes = [];
  const app = {
    _router: { stack: [] },
    get(path, ...middleware) {
      const handler = middleware.at(-1);
      routes.push({ method: "GET", path, handler });
      app._router.stack.push({ route: { path, stack: [{ handle: handler }] } });
    },
    post(path, ...middleware) {
      const handler = middleware.at(-1);
      routes.push({ method: "POST", path, handler });
      app._router.stack.push({ route: { path, stack: [{ handle: handler }] } });
    },
    find(method, path) {
      const layer = app._router.stack.find((entry) => entry.route.path === path
        && routes.some((r) => r.method === method && r.path === path && r.handler === entry.route.stack[0].handle));
      return layer?.route.stack[0].handle;
    },
  };
  return app;
}

function createFakeRed({ nodes = {}, settings = {} } = {}) {
  const registeredTypes = new Map();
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
      registerType(type, constructor) {
        registeredTypes.set(type, constructor);
      },
    },
  };

  return { RED, registeredTypes };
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

function createStreamRequest(rawBody, extra = {}) {
  const req = new EventEmitter();
  Object.assign(req, extra);
  req.destroy = () => {};
  setImmediate(() => {
    if (rawBody !== undefined) req.emit("data", Buffer.from(rawBody));
    req.emit("end");
  });
  return req;
}

module.exports = {
  createFakeRed,
  createFakeResponse,
  createStreamRequest,
};
