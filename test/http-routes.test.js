"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const {
  MAX_BODY_BYTES,
  firstRoute,
  isAnsweredByEditor,
  isCrossSiteRequest,
  isJsonRequest,
  nodeMiddleware,
  normalizeMountPath,
  readJsonBody,
} = require("../lib/http-routes");
const { createFakeRed } = require("./helpers/fake-red");

/** A request stream that is fed by the test. */
function createStream() {
  const req = new EventEmitter();
  req.resumed = false;
  req.destroyed = false;
  req.resume = () => { req.resumed = true; };
  req.destroy = () => { req.destroyed = true; };
  return req;
}

const withStatus = (statusCode) => (error) => error.statusCode === statusCode;

test("mount paths are normalized or refused", () => {
  assert.equal(normalizeMountPath("web-push/"), "/web-push");
  assert.equal(normalizeMountPath(" /a/b_c-1 "), "/a/b_c-1");
  for (const invalid of ["", "/", "/../admin", "/a//b", "/a b", "/a?b", undefined]) {
    assert.equal(normalizeMountPath(invalid), null, String(invalid));
  }
});

test("reads a JSON body from the stream", async () => {
  const req = createStream();
  const pending = readJsonBody(req);
  req.emit("data", Buffer.from('{"a":'));
  req.emit("data", Buffer.from("1}"));
  req.emit("end");
  assert.deepEqual(await pending, { a: 1 });

  const empty = createStream();
  const pendingEmpty = readJsonBody(empty);
  empty.emit("end");
  assert.equal(await pendingEmpty, null);

  const invalid = createStream();
  const pendingInvalid = readJsonBody(invalid);
  invalid.emit("data", Buffer.from("{not json"));
  invalid.emit("end");
  await assert.rejects(pendingInvalid, withStatus(400));

  // Somebody else consumed the stream without leaving a body behind.
  assert.equal(await readJsonBody(Object.assign(createStream(), { readableEnded: true })), null);
});

test("an oversized stream is answered with 413 and then read to its end", async () => {
  const req = createStream();
  const pending = readJsonBody(req);
  req.emit("data", Buffer.alloc(MAX_BODY_BYTES, "x"));
  req.emit("data", Buffer.from("x"));
  await assert.rejects(pending, withStatus(413));

  // The connection stays open, so the client can read the answer. The rest
  // of the body is dropped instead of collected.
  assert.equal(req.resumed, true);
  assert.equal(req.destroyed, false);
  req.emit("data", Buffer.alloc(1024 * 1024));
  assert.equal(req.destroyed, false);
  req.emit("end");

  // A client that keeps sending is cut off.
  req.emit("data", Buffer.from("x"));
  assert.equal(req.destroyed, true);
});

test("a body at the limit is still accepted", async () => {
  const req = createStream();
  const pending = readJsonBody(req);
  const text = JSON.stringify({ padding: "x".repeat(MAX_BODY_BYTES - 14) });
  assert.equal(Buffer.byteLength(text), MAX_BODY_BYTES);
  req.emit("data", Buffer.from(text));
  req.emit("end");
  assert.equal((await pending).padding.length, MAX_BODY_BYTES - 14);
});

test("uses the body of an upstream parser and applies the same limit", async () => {
  const body = { a: 1 };
  assert.equal(await readJsonBody({ body, _body: true, headers: {} }), body);
  assert.equal(await readJsonBody({ body }), body);
  assert.deepEqual(await readJsonBody({ body: {}, _body: true }), {});

  await assert.rejects(readJsonBody({ body, _body: true, headers: { "content-length": String(MAX_BODY_BYTES + 1) } }), withStatus(413));
  assert.equal(await readJsonBody({ body, _body: true, headers: { "content-length": String(MAX_BODY_BYTES) } }), body);
  // Chunked or compressed requests have no usable Content-Length.
  await assert.rejects(readJsonBody({ body: { padding: "x".repeat(MAX_BODY_BYTES) }, _body: true, headers: {} }), withStatus(413));
  await assert.rejects(readJsonBody({ body: { padding: "x".repeat(MAX_BODY_BYTES) }, _body: true, headers: { "content-length": "100" } }), withStatus(413));
});

test("an empty placeholder body does not hide the stream", async () => {
  // body-parser 1.x leaves `{}` on requests it did not parse.
  const req = Object.assign(createStream(), { body: {} });
  const pending = readJsonBody(req);
  req.emit("data", Buffer.from('{"a":1}'));
  req.emit("end");
  assert.deepEqual(await pending, { a: 1 });
});

test("parses text and buffer bodies of other upstream parsers", async () => {
  assert.deepEqual(await readJsonBody({ body: '{"a":1}' }), { a: 1 });
  assert.deepEqual(await readJsonBody({ body: Buffer.from('{"a":2}') }), { a: 2 });
  await assert.rejects(readJsonBody({ body: "{not json" }), withStatus(400));
  await assert.rejects(readJsonBody({ body: "x".repeat(MAX_BODY_BYTES + 1) }), withStatus(413));
  await assert.rejects(readJsonBody({ body: Buffer.alloc(MAX_BODY_BYTES + 1) }), withStatus(413));
});

test("recognizes the JSON content type", () => {
  const withType = (value) => ({ headers: { "content-type": value } });
  assert.equal(isJsonRequest(withType("application/json")), true);
  assert.equal(isJsonRequest(withType("Application/JSON ; charset=UTF-8")), true);
  for (const other of ["text/plain", "application/x-www-form-urlencoded", "application/json, text/plain", "text/plain; application/json", "application/ld+json", ""]) {
    assert.equal(isJsonRequest(withType(other)), false, other);
  }
  assert.equal(isJsonRequest({ headers: {} }), false);
  assert.equal(isJsonRequest({}), false);
});

test("tells requests of the own page from requests of other sites", () => {
  const crossSite = (headers) => isCrossSiteRequest({ headers });

  assert.equal(isCrossSiteRequest({}), false);
  assert.equal(crossSite({ host: "nodered.example" }), false);

  assert.equal(crossSite({ "sec-fetch-site": "same-origin" }), false);
  assert.equal(crossSite({ "sec-fetch-site": "Same-Origin", origin: "https://nodered.example", host: "localhost:1880" }), false);
  for (const site of ["cross-site", "same-site", "none", "unknown"]) {
    assert.equal(crossSite({ "sec-fetch-site": site, origin: "https://nodered.example", host: "nodered.example" }), true, site);
  }

  assert.equal(crossSite({ origin: "https://nodered.example", host: "nodered.example" }), false);
  assert.equal(crossSite({ origin: "https://NodeRED.example", host: "nodered.EXAMPLE" }), false);
  assert.equal(crossSite({ origin: "http://localhost:1880", host: "localhost:1880" }), false);
  assert.equal(crossSite({ origin: "https://nodered.example", host: "localhost:1880", "x-forwarded-host": "nodered.example" }), false);
  assert.equal(crossSite({ origin: "https://nodered.example", host: "localhost:1880", "x-forwarded-host": "a.example , nodered.example" }), false);
  assert.equal(crossSite({ origin: "https://nodered.example", host: "localhost:1880", forwarded: "for=192.0.2.1;host=nodered.example" }), false);
  assert.equal(crossSite({ origin: "https://nodered.example", host: "localhost:1880", forwarded: 'for=192.0.2.1, for=198.51.100.7;Host="nodered.example"' }), false);

  assert.equal(crossSite({ origin: "https://evil.example", host: "nodered.example" }), true);
  assert.equal(crossSite({ origin: "https://nodered.example.evil.example", host: "nodered.example" }), true);
  assert.equal(crossSite({ origin: "https://nodered.example:8443", host: "nodered.example" }), true);
  assert.equal(crossSite({ origin: "https://evil.example", host: "nodered.example", forwarded: "for=evil.example;by=nodered.example" }), true);
  assert.equal(crossSite({ origin: "null", host: "nodered.example" }), true);
  assert.equal(crossSite({ origin: "https://nodered.example" }), true);
});

test("collects the middleware of the httpNodeMiddleware setting", () => {
  const first = () => {};
  const second = () => {};
  assert.deepEqual(nodeMiddleware({ httpNodeMiddleware: first }), [first]);
  assert.deepEqual(nodeMiddleware({ httpNodeMiddleware: [first, [second], "x", null] }), [first, second]);
  assert.deepEqual(nodeMiddleware({ httpNodeMiddleware: { handler: first } }), []);
  assert.deepEqual(nodeMiddleware({}), []);
  assert.deepEqual(nodeMiddleware(undefined), []);
});

test("finds the route that an Express app asks first", () => {
  const layer = (path, methods) => ({ match: (requested) => requested === path, route: { path, methods } });
  const first = layer("/push/", { get: true });
  const second = layer("/push/", { get: true });
  const anyMethod = layer("/all", { _all: true });
  // Middleware has no route: it may answer as well, but nobody can tell.
  const stack = [{ match: () => true }, layer("/push/", { post: true }), first, second, anyMethod];

  // Express 4 keeps its router in "_router", and asking for "router" throws.
  const express4 = { _router: { stack }, get router() { throw new Error("'app.router' is deprecated!"); } };
  const express5 = { router: Object.assign(() => {}, { stack }) };
  for (const app of [express4, express5]) {
    assert.equal(firstRoute(app, "get", "/push/"), first.route);
    assert.equal(firstRoute(app, "post", "/all"), anyMethod.route);
    assert.equal(firstRoute(app, "get", "/other"), undefined);
  }

  // An Express 4 app has no router before its first route; other servers show none at all.
  const empty = { get router() { throw new Error("'app.router' is deprecated!"); } };
  for (const app of [empty, {}, undefined]) {
    assert.equal(firstRoute(app, "get", "/push/"), undefined);
  }
});

test("knows the paths that the editor answers itself", () => {
  const answered = (path, settings = {}, method = "get") => isAnsweredByEditor(createFakeRed({ settings }).RED, method, path);

  for (const path of ["/flows", "/Flows", "/flows/", "/nodes", "/settings", "/settings/user", "/icons", "/theme", "/library/local/flows"]) {
    assert.equal(answered(path), true, path);
  }
  // Only what a request for the page would really run into.
  for (const path of ["/web-push", "/push", "/flow", "/flowsheet", "/settings/push", "/my/flows", "/library", "/webpush-admin"]) {
    assert.equal(answered(path), false, path);
  }
  assert.equal(answered("/flows", {}, "post"), false);

  // Without the editor its own files are gone, but not the admin API.
  assert.equal(answered("/theme", { disableEditor: true }), false);
  assert.equal(answered("/flows", { disableEditor: true }), true);

  // With roots of their own the two only meet where one root lies below the other.
  assert.equal(answered("/flows", { httpAdminRoot: false }), false);
  assert.equal(answered("/false/flows", { httpAdminRoot: false }), false);
  assert.equal(answered("/flows", { httpAdminRoot: "/admin" }), false);
  assert.equal(answered("/admin/flows", { httpAdminRoot: "/admin" }), true);
  assert.equal(answered("/Admin/flows", { httpAdminRoot: "/admin" }), true);
  assert.equal(answered("/admin", { httpAdminRoot: "admin/" }), true);
  assert.equal(answered("/admin/", { httpAdminRoot: "/admin" }), true);
  assert.equal(answered("/administrator", { httpAdminRoot: "/admin" }), false);
  assert.equal(answered("/flows", { httpNodeRoot: "/api" }), false);
  assert.equal(answered("/flows", { httpAdminRoot: "/red", httpNodeRoot: "/red" }), true);
  assert.equal(answered("/red/flows", { httpAdminRoot: "/api/red", httpNodeRoot: "/api" }), true);
});

test("a route that another node added to the editor counts as well", () => {
  const { RED } = createFakeRed();
  RED.httpAdmin.get("/tools/push", () => {});
  assert.equal(isAnsweredByEditor(RED, "get", "/tools/push"), true);
  assert.equal(isAnsweredByEditor(RED, "post", "/tools/push"), false);
  assert.equal(isAnsweredByEditor(RED, "get", "/push"), false);
});
