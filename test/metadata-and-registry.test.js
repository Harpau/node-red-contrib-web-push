"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { KNOWN_PUSH_SERVICE_HOSTS, KNOWN_PUSH_SERVICE_SUFFIXES } = require("../lib/subscriptions");

const rootDir = path.resolve(__dirname, "..");
const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const packageLock = JSON.parse(fs.readFileSync(path.join(rootDir, "package-lock.json"), "utf8"));
const expectedTypes = ["web-push config", "web-push subscribe", "web-push send", "web-push devices"];

test("package metadata", () => {
  assert.equal(packageJson.name, "@compeso/node-red-contrib-web-push");
  assert.equal(packageLock.version, packageJson.version);
  assert.equal(packageLock.packages[""].version, packageJson.version);
  assert.equal(packageJson.engines.node, ">=22.0.0");
  assert.equal(packageJson.engines["node-red"], packageJson["node-red"].version);
  assert.ok(packageJson.keywords.includes("node-red"));
  for (const field of ["homepage", "bugs", "repository"]) {
    assert.match(JSON.stringify(packageJson[field]), /Harpau\/node-red-contrib-web-push/);
  }
  assert.deepEqual(Object.keys(packageJson.dependencies), ["web-push"]);
});

test("registry entries, runtime types and editor types are consistent", () => {
  const nodes = packageJson["node-red"].nodes;
  assert.deepEqual(Object.keys(nodes), expectedTypes);

  for (const [type, runtimePath] of Object.entries(nodes)) {
    const registered = [];
    require(path.join(rootDir, runtimePath))({
      settings: {},
      nodes: { registerType: (name) => registered.push(name), createNode() {}, getNode() {} },
    });
    assert.deepEqual(registered, [type]);

    const html = fs.readFileSync(path.join(rootDir, runtimePath.replace(/\.js$/, ".html")), "utf8");
    assert.match(html, new RegExp(`RED\\.nodes\\.registerType\\(\\s*${JSON.stringify(type)}\\s*,`));
    assert.ok(html.includes(`data-template-name="${type}"`));
    // The help is in nodes/locales, one file per language: see test/locales.test.js.
  }
});

test("the script for the QR code is part of the package, and the dialog fetches it by itself", () => {
  assert.ok(packageJson.files.includes("resources"));
  // Everything in this folder is served to anyone who can reach the editor.
  assert.deepEqual(fs.readdirSync(path.join(rootDir, "resources")), ["qr.js"]);
  // Node-RED serves the folder under the name of the package.
  const dialog = fs.readFileSync(path.join(rootDir, "nodes", "web-push-subscribe.html"), "utf8");
  assert.ok(dialog.includes(`const QR_SCRIPT = "resources/${packageJson.name}/qr.js";`));
  // A script that a node file names itself must load, or Node-RED 4 shows
  // none of the nodes of the package. So no node file names one.
  for (const runtimePath of Object.values(packageJson["node-red"].nodes)) {
    const html = fs.readFileSync(path.join(rootDir, runtimePath.replace(/\.js$/, ".html")), "utf8");
    assert.doesNotMatch(html, /<script[^>]*\ssrc\s*=/i, runtimePath);
  }
});

test("example flows parse, use only known types and contain no keys", () => {
  const examplesDir = path.join(rootDir, "examples");
  const files = fs.readdirSync(examplesDir).filter((file) => file.endsWith(".json"));
  assert.ok(files.length > 0);
  const coreTypes = new Set(["tab", "inject", "debug", "function", "change"]);

  for (const file of files) {
    const flow = JSON.parse(fs.readFileSync(path.join(examplesDir, file), "utf8"));
    for (const node of flow) {
      assert.ok(coreTypes.has(node.type) || expectedTypes.includes(node.type), `${file}: ${node.type}`);
      if (node.type === "web-push config") {
        assert.equal(node.publicKey, "");
        assert.equal(node.credentials, undefined);
      }
    }
  }
});

/** The settings that a node file declares: the names in its `defaults`. */
function declaredSettings(type) {
  const html = fs.readFileSync(path.join(rootDir, "nodes", `${type.replace(" ", "-")}.html`), "utf8");
  const block = html.match(/\n {4}defaults: \{\n([\s\S]*?)\n {4}\},\n/)[1];
  return [...block.matchAll(/^ {6}([A-Za-z]+): \{/gm)].map((match) => match[1]);
}

test("example flows carry every setting of their nodes, as the editor of this version saves them", () => {
  // A node that lacks a setting still runs. But the editor marks it as
  // changed as soon as its dialog is closed, and the person who only looked
  // is asked to deploy.
  assert.deepEqual(declaredSettings("web-push devices"), ["name", "config", "action"]);
  const ofTheEditor = new Set(["id", "type", "z", "x", "y", "wires"]);
  const examplesDir = path.join(rootDir, "examples");
  let checked = 0;
  for (const file of fs.readdirSync(examplesDir).filter((name) => name.endsWith(".json"))) {
    for (const node of JSON.parse(fs.readFileSync(path.join(examplesDir, file), "utf8"))) {
      if (expectedTypes.includes(node.type)) {
        const settings = declaredSettings(node.type);
        assert.deepEqual(Object.keys(node).filter((name) => !ofTheEditor.has(name)).sort(), [...settings].sort(), `${file}: ${node.type}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 4, "nodes of this package in the examples");
});

test("README documents every node type and the npm package", () => {
  const readme = fs.readFileSync(path.join(rootDir, "README.md"), "utf8");
  assert.ok(readme.includes(packageJson.name));
  for (const type of expectedTypes) {
    assert.ok(readme.includes(type), type);
  }
});

test("README names every push service on the allowlist", () => {
  const readme = fs.readFileSync(path.join(rootDir, "README.md"), "utf8");
  for (const host of [...KNOWN_PUSH_SERVICE_SUFFIXES, ...KNOWN_PUSH_SERVICE_HOSTS]) {
    assert.ok(readme.includes(`\`${host}\``) || readme.includes(`\`*.${host}\``), host);
  }
});

test("the changelog has a section for the package version", () => {
  const changelog = fs.readFileSync(path.join(rootDir, "CHANGELOG.md"), "utf8");
  const headings = changelog.match(/^## .*$/gm);
  assert.ok(headings[0].startsWith(`## ${packageJson.version} `), headings[0]);
});

test("no workflow makes a version public, and only a person can start a release", () => {
  const dir = path.join(rootDir, ".github", "workflows");
  const workflows = Object.fromEntries(fs.readdirSync(dir).map((file) => {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    return [file, text.replace(/^\s*#.*$/gm, "")];
  }));
  assert.deepEqual(Object.keys(workflows).sort(), ["ci.yml", "release.yml"]);
  for (const [file, workflow] of Object.entries(workflows)) {
    // "npm stage publish" leaves the version with npm until a person approves it there.
    assert.doesNotMatch(workflow, /npm publish/, file);
    // A token stored on GitHub could publish without that approval.
    assert.doesNotMatch(workflow, /secrets\.|_authToken|NODE_AUTH_TOKEN/, file);
  }
  const [, triggers] = /^on:\n((?:[ \t].*\n|\n)+)/m.exec(workflows["release.yml"]);
  assert.deepEqual(triggers.match(/^ {2}\w+/gm), ["  workflow_dispatch"]);
});
