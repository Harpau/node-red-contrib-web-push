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
