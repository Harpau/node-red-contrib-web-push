"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const {
  MAX_BODY_BYTES,
  isCrossSiteRequest,
  isJsonRequest,
  nodeMiddleware,
  normalizeMountPath,
  readJsonBody,
} = require("../lib/http-routes");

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
