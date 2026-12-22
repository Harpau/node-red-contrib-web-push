"use strict";

const { EventEmitter } = require("node:events");

const plainPath = (path) => path.toLowerCase().replace(/\/$/, "");

function createFakeHttp() {
  const routes = [];
  // Like Express: the last callback is the handler, the ones before it are
  // middleware, and arrays of callbacks are flattened.
  const register = (method) => (path, ...callbacks) => {
    const chain = callbacks.flat(Infinity);
    routes.push({ method, path, handler: chain.at(-1), chain });
    app._router.stack.push({
      // Like Express: without regard to case and to a slash at the end.
      match: (requested) => plainPath(requested) === plainPath(path),
      route: { path, methods: { [method.toLowerCase()]: true }, stack: chain.map((handle) => ({ handle })) },
    });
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

/** A property of a message by its path, like RED.util.getMessageProperty: a missing parent throws. */
function readPath(msg, expression) {
  if (typeof expression !== "string" || !/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(expression)) {
    throw Object.assign(new Error(`Invalid property expression: ${expression}`), { code: "INVALID_EXPR" });
  }
  return expression.split(".").reduce((value, key) => value[key], msg);
}

/**
 * `context` holds what flows have stored (`{ flow: {...}, global: {...} }`)
 * and `env` the environment variables, for RED.util.evaluateNodeProperty.
 * `contextError` makes every read of the context fail, as with a context
 * store that does not answer. `RED.propertyReads` lists what was asked.
 */
function createFakeRed({ nodes = {}, settings = {}, context = {}, env = {}, contextError } = {}) {
  const registeredTypes = new Map();
  const typeOptions = new Map();
  const httpNode = createFakeHttp();
  const httpAdmin = createFakeHttp();

  const RED = {
    settings,
    httpNode,
    httpAdmin,
    events: new EventEmitter(),
    propertyReads: [],
    flow: [],
    auth: { needsPermission: () => (req, res, next) => next() },
    util: {
      // As in Node-RED: with a callback the result arrives there, for the
      // context only later; a failure is the first argument of the callback.
      // The context and the variables of a flow belong to a node: a call
      // without one gets the name back for the context and nothing for a
      // variable. A key that refers to the message is worked out before the
      // context is asked, and a broken one throws right there, callback or
      // not. This stand-in knows no such references, so each one is broken.
      evaluateNodeProperty(value, type, node, msg, callback) {
        RED.propertyReads.push({ value, type });
        if ((type === "flow" || type === "global") && node) {
          if (/\[msg/.test(value)) {
            throw Object.assign(new Error(`Invalid property expression: ${value}`), { code: "INVALID_EXPR" });
          }
          setImmediate(() => {
            if (contextError) {
              callback(contextError);
            } else {
              callback(undefined, (context[type] || {})[value]);
            }
          });
          return undefined;
        }
        let result;
        try {
          if (type === "msg") {
            result = readPath(msg, value);
          } else if (type === "env") {
            result = node && Object.hasOwn(env, value) ? env[value] : "";
          } else {
            result = value;
          }
        } catch (error) {
          if (callback) {
            callback(error);
            return undefined;
          }
          throw error;
        }
        if (callback) {
          callback(undefined, result);
          return undefined;
        }
        return result;
      },
    },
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
      /** The configurations of the deployed flow; tests fill RED.flow. */
      eachNode(callback) {
        RED.flow.forEach(callback);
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
