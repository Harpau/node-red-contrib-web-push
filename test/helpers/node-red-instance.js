"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const { createVapidKeys } = require("./fixtures");

// Starts a real Node-RED with this package installed, for the tests in
// test/integration and test/browser. Node-RED is no dependency of this
// package: the tests run when it is installed next to it (npm install
// --no-save node-red) or when NODE_RED_PATH names the folder of an installed
// node-red package.

const packageRoot = path.resolve(__dirname, "..", "..");
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 5_000;
// Longer than 12 characters and with a character that HTML escapes.
const APP_TITLE = "Workshop & Garden Alerts";

/** Path of the red.js start script of an installed Node-RED, or null. */
function findNodeRed() {
  const candidates = [];
  if (process.env.NODE_RED_PATH) {
    candidates.push(path.join(process.env.NODE_RED_PATH, "red.js"));
  }
  try {
    candidates.push(require.resolve("node-red/red.js", { paths: [packageRoot] }));
  } catch {
    // not installed
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** One HTTP request with full control over headers and body. */
function request(port, { method = "GET", path: requestPath, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: requestPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const bytes = Buffer.concat(chunks);
        const text = bytes.toString("utf8");
        resolve({
          status: res.statusCode,
          headers: res.headers,
          bytes,
          text,
          json: () => JSON.parse(text),
        });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

function settingsFile({ port, extraSettings }) {
  return `module.exports = {
  uiPort: ${port},
  uiHost: "127.0.0.1",
  flowFile: "flows.json",
  // Plain credentials file: the test keys are generated for each run.
  credentialSecret: false,
  telemetry: { enabled: false, updateNotification: false },
  editorTheme: { tours: false },
  logging: { console: { level: "info", metrics: false, audit: false } },
  ${extraSettings}
};
`;
}

const setFromPayload = (property) => ({ t: "set", p: property, pt: "msg", to: `payload.${property}`, tot: "msg" });

/**
 * Nodes that let a test drive the devices node and the send nodes with HTTP
 * requests to "/test-flow/...". An answer is the device list, what a send
 * node wrote into msg.webPush, or the text of an error with status 422.
 * ("/flow/..." would not do: by default the editor API owns that path.)
 */
function flowUnderTest() {
  const node = (id, type, y, properties, wires) => ({ id, type, z: "tab1", name: "", x: 300, y, ...properties, wires });
  const httpIn = (id, method, url, y, next) => node(id, "http in", y, { url, method, upload: false, swaggerDoc: "" }, [[next]]);
  const change = (id, y, rules, next) => node(id, "change", y, { rules }, [[next]]);
  return [
    httpIn("in-list", "get", "/test-flow/devices", 160, "devices-list"),
    node("devices-list", "web-push devices", 160, { config: "cfg1", action: "list" }, [["out"]]),

    httpIn("in-change", "post", "/test-flow/devices", 220, "pick-change"),
    change("pick-change", 220, [setFromPayload("action"), setFromPayload("devices")], "devices-change"),
    node("devices-change", "web-push devices", 220, { config: "cfg1", action: "msg" }, [["out"]]),

    httpIn("in-send", "post", "/test-flow/send", 280, "pick-send"),
    change("pick-send", 280, [setFromPayload("devices"), { t: "set", p: "payload", pt: "msg", to: "Sent by the test flow", tot: "str" }], "send"),
    node("send", "web-push send", 280, { config: "cfg1", target: "devices", devices: "", title: "Node-RED", ttl: "60", urgency: "normal" }, [["report"], ["report"]]),
    change("report", 280, [{ t: "set", p: "payload", pt: "msg", to: "webPush", tot: "msg" }], "out"),

    // A send node that reads its title from the message, its click URL from
    // the flow context and its icon from an environment variable of the tab.
    httpIn("in-sourced", "post", "/test-flow/send-sourced", 460, "pick-sourced"),
    change("pick-sourced", 460, [
      setFromPayload("devices"),
      setFromPayload("heading"),
      { t: "set", p: "pushUrl", pt: "flow", to: "payload.url", tot: "msg" },
      { t: "set", p: "payload", pt: "msg", to: "Sent by the test flow", tot: "str" },
    ], "send-sourced"),
    node("send-sourced", "web-push send", 460, {
      config: "cfg1",
      target: "devices",
      devices: "",
      title: "heading",
      titleType: "msg",
      url: "pushUrl",
      urlType: "flow",
      icon: "WEB_PUSH_TEST_ICON",
      iconType: "env",
      ttl: "60",
      urgency: "normal",
    }, [["report"], ["report"]]),
    // The same with an environment variable that holds no address.
    httpIn("in-bad-env", "post", "/test-flow/send-bad-env", 520, "pick-bad-env"),
    change("pick-bad-env", 520, [setFromPayload("devices"), { t: "set", p: "payload", pt: "msg", to: "Sent by the test flow", tot: "str" }], "send-bad-env"),
    node("send-bad-env", "web-push send", 520, {
      config: "cfg1",
      target: "devices",
      devices: "",
      title: "Node-RED",
      titleType: "str",
      icon: "WEB_PUSH_TEST_NO_ADDRESS",
      iconType: "env",
      ttl: "60",
      urgency: "normal",
    }, [["report"], ["report"]]),
    // A send node that opens the click URL at once, and takes the whole payload as it is.
    httpIn("in-direct", "post", "/test-flow/send-direct", 700, "pick-direct"),
    change("pick-direct", 700, [setFromPayload("devices")], "send-direct"),
    node("send-direct", "web-push send", 700, {
      config: "cfg1",
      target: "devices",
      devices: "",
      title: "Node-RED",
      url: "/dashboard",
      tapOpens: "url",
      ttl: "60",
      urgency: "normal",
    }, [["report"], ["report"]]),

    // What every node of the tab shows as its status, by the id of the node.
    node("status", "status", 580, { scope: null }, [["keep-status"]]),
    node("keep-status", "function", 580, {
      func: 'const all = flow.get("status") || {};\nall[msg.status.source.id] = msg.status.text;\nflow.set("status", all);',
      outputs: 0,
    }, []),
    httpIn("in-status", "get", "/test-flow/status", 640, "read-status"),
    change("read-status", 640, [{ t: "set", p: "payload", pt: "msg", to: "status", tot: "flow" }], "out"),

    node("catch", "catch", 340, { scope: null, uncaught: false }, [["report-error"]]),
    change("report-error", 340, [
      { t: "set", p: "payload", pt: "msg", to: "error.message", tot: "msg" },
      { t: "set", p: "statusCode", pt: "msg", to: "422", tot: "num" },
    ], "out"),
    node("out", "http response", 400, { statusCode: "", headers: {} }, []),
  ];
}

/**
 * Starts Node-RED with one config node, one subscribe node on "/push" and
 * the nodes of flowUnderTest().
 * `extraSettings` is JavaScript source that is placed into settings.js.
 * `httpNodeRoot` is the path below which Node-RED serves its HTTP nodes, such
 * as "/api". Without it they are served at the root, like the editor.
 * `storeFile` is the content of a store file that exists before the start.
 * `language` is the language setting of the subscribe node.
 * `config` holds further settings of the config node and `moreNodes` further
 * nodes of the tab, which Node-RED creates after the others.
 * `env` holds environment variables that only this Node-RED gets.
 */
async function startNodeRed({
  redJs,
  extraSettings = "",
  httpNodeRoot = "",
  code,
  maxNewPerHour = 10,
  maxSubscriptions = 20,
  storeFile,
  language = "en",
  config = {},
  moreNodes = [],
  env = {},
}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-push-node-red-"));
  const storePath = path.join(userDir, "web-push", "cfg1.json");
  if (storeFile !== undefined) {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, storeFile);
  }
  const port = await freePort();
  const keys = createVapidKeys();

  // Node-RED finds modules in <userDir>/node_modules. The link makes it load
  // this working copy the same way as an installed package.
  const scopeDir = path.join(userDir, "node_modules", "@compeso");
  const linkPath = path.join(scopeDir, "node-red-contrib-web-push");
  fs.mkdirSync(scopeDir, { recursive: true });
  fs.symlinkSync(packageRoot, linkPath, "dir");
  fs.writeFileSync(path.join(userDir, "package.json"), JSON.stringify({
    name: "web-push-test-user-dir",
    private: true,
    dependencies: { "@compeso/node-red-contrib-web-push": "*" },
  }));

  fs.writeFileSync(path.join(userDir, "flows.json"), JSON.stringify([
    {
      id: "tab1",
      type: "tab",
      label: "Web Push test",
      env: [
        { name: "WEB_PUSH_TEST_ICON", value: "https://nodered.example/icon.png", type: "str" },
        { name: "WEB_PUSH_TEST_NO_ADDRESS", value: "not an address", type: "str" },
      ],
    },
    {
      id: "cfg1",
      type: "web-push config",
      name: "",
      subject: "mailto:admin@example.invalid",
      publicKey: keys.publicKey,
      maxSubscriptions,
      clickUrl: "",
      pushServices: "",
      ...config,
    },
    {
      id: "sub1",
      type: "web-push subscribe",
      z: "tab1",
      name: "",
      config: "cfg1",
      path: "/push",
      title: APP_TITLE,
      language,
      maxNewPerHour,
      x: 120,
      y: 80,
      wires: [[]],
    },
    ...flowUnderTest(),
    ...moreNodes,
  ]));
  const credentials = { cfg1: { privateKey: keys.privateKey } };
  if (code) {
    credentials.sub1 = { code };
  }
  fs.writeFileSync(path.join(userDir, "flows_cred.json"), JSON.stringify(credentials));
  const rootSetting = httpNodeRoot ? `httpNodeRoot: ${JSON.stringify(httpNodeRoot)},\n  ` : "";
  fs.writeFileSync(path.join(userDir, "settings.js"), settingsFile({ port, extraSettings: `${rootSetting}${extraSettings}` }));

  let output = "";
  const child = spawn(process.execPath, [redJs, "--userDir", userDir, "--settings", path.join(userDir, "settings.js")], {
    cwd: userDir,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGINT");
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
      await exited;
      clearTimeout(timer);
    }
    fs.rmSync(linkPath, { force: true });
    fs.rmSync(userDir, { recursive: true, force: true });
  };

  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      await stop();
      throw new Error(`Node-RED exited during start:\n${output}`);
    }
    try {
      const page = await request(port, { path: `${httpNodeRoot}/push/` });
      if (page.status !== 404) {
        break;
      }
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`Node-RED did not serve the subscribe page in time:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  return {
    port,
    userDir,
    keys,
    storePath,
    output: () => output,
    /** Resolves with the log once it matches; the log arrives a moment after a request. */
    async waitForOutput(pattern, timeoutMs = 5_000) {
      const until = Date.now() + timeoutMs;
      while (!pattern.test(output)) {
        if (Date.now() > until) {
          throw new Error(`the Node-RED log does not match ${pattern}:\n${output}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return output;
    },
    request: (options) => request(port, options),
    /** Deploys what `change(nodes)` makes of the flows, like the editor with "Modified Nodes". */
    async deploy(change) {
      const nodes = (await request(port, { path: "/flows" })).json();
      const answer = await request(port, {
        method: "POST",
        path: "/flows",
        headers: { "Content-Type": "application/json", "Node-RED-Deployment-Type": "nodes" },
        body: JSON.stringify(change(nodes)),
      });
      if (answer.status !== 204) {
        throw new Error(`deploy failed: HTTP ${answer.status} ${answer.text}`);
      }
    },
    /** Subscriptions in the store file of the config node. */
    stored() {
      return fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, "utf8")).subscriptions : [];
    },
    stop,
  };
}

module.exports = {
  APP_TITLE,
  findNodeRed,
  startNodeRed,
};
