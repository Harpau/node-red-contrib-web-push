"use strict";

// What the tests in test/browser need besides Node-RED: a real Chromium,
// HTTPS with a certificate of their own, and a push service. All of it runs
// on this machine, and nothing that the tests do leaves it.

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pipeline } = require("node:stream");
const tls = require("node:tls");

const ece = require("http_ece");

const { createClientKeys } = require("./fixtures");
const { findNodeRed } = require("./node-red-instance");

/** Playwright, or null where it is not installed. Like Node-RED it is no dependency of this package. */
function findPlaywright() {
  try {
    return require("playwright");
  } catch {
    return null;
  }
}

/**
 * Why the tests in test/browser cannot run here, or false where they can.
 * With REQUIRE_BROWSER_TESTS, which the CI sets, nothing may be missing.
 */
function reasonToSkip() {
  let reason = false;
  if (!findNodeRed()) {
    reason = "node-red is not installed (npm install --no-save node-red, or set NODE_RED_PATH)";
  } else if (!findPlaywright()) {
    reason = "playwright is not installed (npm install --no-save playwright, then npx playwright install chromium)";
  }
  if (reason && process.env.REQUIRE_BROWSER_TESTS) {
    throw new Error(reason);
  }
  return reason;
}

/**
 * Starts Chromium without a window. "chromium" is the complete browser: the
 * smaller "headless shell", which Playwright starts otherwise, crashes when a
 * push message arrives. Whatever a page asks for, this browser finds no other
 * machine than this one.
 */
function launchBrowser() {
  return findPlaywright().chromium.launch({
    channel: "chromium",
    args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"],
  });
}

/**
 * Opens a page in a context of its own, which is a browser that has never
 * been here before. `problems` collects what the page reports about itself:
 * errors of its scripts and what its security policy refused. That a request
 * failed is no problem of the page; some tests make requests fail.
 */
async function openPage(browser, options) {
  const context = await browser.newContext({ deviceScaleFactor: 1, ...options });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      problems.push(message.text());
    }
  });
  return { context, page, problems };
}

/** Waits until `look()` returns what is expected, and shows the difference where it never does. */
async function eventually(look, expected) {
  const until = Date.now() + 10_000;
  for (;;) {
    const seen = await look();
    try {
      assert.deepEqual(seen, expected);
      return;
    } catch (error) {
      if (Date.now() > until) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

/** A certificate for this machine, made anew for every run and valid for two days. Needs the openssl command. */
function createCertificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-certificate-"));
  const keyFile = path.join(dir, "key.pem");
  const certFile = path.join(dir, "cert.pem");
  try {
    execFileSync("openssl", [
      "req", "-x509", "-nodes", "-days", "2",
      "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout", keyFile, "-out", certFile,
    ], { stdio: "pipe" });
    return {
      key: fs.readFileSync(keyFile),
      cert: fs.readFileSync(certFile),
      /** Named in NODE_EXTRA_CA_CERTS, this file makes a Node.js process trust the certificate. */
      certFile,
      remove: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Listens on a free port of this machine. `stop` also ends the connections that are still open. */
async function listen(server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: server.address().port,
    stop: () => new Promise((resolve) => {
      server.close(resolve);
      for (const socket of sockets) {
        socket.destroy();
      }
    }),
  };
}

/** HTTPS in front of a server on this machine that speaks HTTP, the way a tunnel or a reverse proxy adds it. */
function startTlsFront(port, { key, cert }) {
  return listen(tls.createServer({ key, cert }, (outside) => {
    const inside = net.connect(port, "127.0.0.1");
    pipeline(outside, inside, outside, () => { /* either side may hang up */ });
  }));
}

/**
 * A push service that accepts every message and keeps it. Its `host` belongs
 * into the setting "Push services" of the config node, and its certificate
 * into NODE_EXTRA_CA_CERTS of the Node-RED process.
 */
async function startPushService({ key, cert }) {
  const messages = [];
  const { port, stop } = await listen(https.createServer({ key, cert }, (req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      messages.push({ path: req.url, body: Buffer.concat(chunks) });
      res.writeHead(201).end();
    });
  }));
  const host = `localhost:${port}`;
  return {
    host,
    stop,
    /** A subscription as a browser gets it from its push service. `received()` reads what was sent to it. */
    subscribe() {
      const client = createClientKeys();
      const id = crypto.randomUUID();
      const decrypt = ({ body }) => JSON.parse(ece.decrypt(body, {
        version: "aes128gcm",
        privateKey: client.ecdh,
        authSecret: client.auth.toString("base64url"),
      }).toString("utf8"));
      return {
        endpoint: `https://${host}/${id}`,
        keys: client.keys,
        received: () => messages.filter((message) => message.path === `/${id}`).map(decrypt),
      };
    },
  };
}

/**
 * Stands in for the part of the browser that gets a subscription from its
 * push service: for Chromium that is a server of Google, which no test should
 * ask. Runs in the page before its own scripts (`addInitScript`) and hands
 * out `subscriptions`, one after the other. Like the browser it keeps a
 * subscription across visits until the page gives it up, and it hands out the
 * same one again for as long as it lasts.
 */
function pushStandIn(subscriptions) {
  if (!("PushManager" in window)) {
    return;
  }
  const KEY = "test:push-stand-in";
  const load = () => JSON.parse(localStorage.getItem(KEY) || '{"handedOut":0}');
  const save = (state) => localStorage.setItem(KEY, JSON.stringify(state));
  const wrap = ({ current }) => ({
    endpoint: current.endpoint,
    options: { userVisibleOnly: true, applicationServerKey: Uint8Array.from(current.serverKey).buffer },
    toJSON: () => ({ endpoint: current.endpoint, expirationTime: null, keys: current.keys }),
    unsubscribe: async () => {
      save({ handedOut: load().handedOut });
      return true;
    },
  });
  PushManager.prototype.getSubscription = async () => {
    const state = load();
    return state.current ? wrap(state) : null;
  };
  PushManager.prototype.subscribe = async ({ applicationServerKey }) => {
    const state = load();
    if (!state.current) {
      state.current = { ...subscriptions[state.handedOut], serverKey: Array.from(applicationServerKey) };
      state.handedOut += 1;
      save(state);
    }
    return wrap(state);
  };
}

/**
 * Hands a message to the service worker of the page, as the browser does when
 * the push service delivers one, and waits until its notification is shown.
 * Without the wait, a test that asks for the notifications in that moment
 * makes Chromium forget the new one now and then.
 */
async function deliverPushMessage(page, message) {
  const [worker] = page.context().serviceWorkers();
  await worker.evaluate(() => {
    const { registration } = self;
    self.notificationShown = new Promise((resolve) => {
      registration.showNotification = async (...options) => {
        delete registration.showNotification;
        await registration.showNotification(...options);
        resolve();
      };
    });
  });
  const session = await page.context().newCDPSession(page);
  try {
    const registered = new Promise((resolve) => {
      session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
        const scope = new URL("./", page.url()).href;
        const own = registrations.find((registration) => registration.scopeURL === scope && !registration.isDeleted);
        if (own) {
          resolve(own.registrationId);
        }
      });
    });
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.deliverPushMessage", {
      origin: new URL(page.url()).origin,
      registrationId: await registered,
      data: JSON.stringify(message),
    });
    await worker.evaluate(() => self.notificationShown);
  } finally {
    await session.detach();
  }
}

module.exports = {
  createCertificate,
  deliverPushMessage,
  eventually,
  launchBrowser,
  openPage,
  pushStandIn,
  reasonToSkip,
  startPushService,
  startTlsFront,
};
