"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { normalizeMountPath } = require("../lib/http-routes");
const { DEFAULT_HISTORY_SIZE, parseHistorySize } = require("../lib/message-history");
const { chooseTapTarget, parseClickTarget } = require("../lib/notification");
const { parsePushServices } = require("../lib/subscriptions");

// What the editor says about a field and what the runtime does with it are
// two pieces of code: a validator in the .html file of a node and a function
// in lib. Here the scripts of the .html files run without an editor, so that
// both can be asked about the same values. test/browser opens the dialogs.

/** The definition that a node file registers with the editor. `dialog` holds the values of open fields. */
function loadDefinition(file, dialog = {}) {
  const html = fs.readFileSync(path.join(__dirname, "..", "nodes", `${file}.html`), "utf8");
  const script = /<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(html)[1];
  const calls = [];
  let definition;
  // Stand-ins for the validators of Node-RED that these files use.
  const validators = {
    number: () => () => true,
    regex: (pattern) => (value) => pattern.test(value),
    typedInput: (typeField) => (value) => { calls.push({ typeField, value }); return "asked Node-RED"; },
  };
  const RED = { validators, nodes: { registerType: (type, options) => { definition = options; } } };
  vm.runInNewContext(script, { RED, URL, $: (selector) => ({ val: () => dialog[selector] }) });
  // As in the editor: a text of the catalog by its key.
  definition._ = (key) => `text of ${key}`;
  return { definition, calls };
}

/** Asks a validator the way the editor does: about the value of a node, and for a text about what is wrong. */
function ask(definition, field, value, node = {}) {
  const { validate } = definition.defaults[field];
  // Node-RED only passes a text on when the validator names two parameters.
  assert.equal(validate.length, 2, field);
  const answer = validate.call({ _def: definition, ...node }, value, {});
  // Older code asks without options and wants to hear yes or no.
  assert.equal(validate.call({ _def: definition, ...node }, value), answer === true, `${field}: ${value}`);
  return answer;
}

const accepts = (parse) => {
  try {
    parse();
    return true;
  } catch {
    return false;
  }
};

const CLICK_URLS = {
  valid: [
    "", "  ", "/", "/dashboard", " /dashboard ", "/dashboard?room=1#top", "/a b", "/..//x", "/%2F",
    "https://nodered.example/ui/", "http://10.0.0.5:1880/ui", "HTTPS://NodeRED.example", "https:nodered.example",
  ],
  invalid: [
    "dashboard", "nodered.example/ui", "//evil.example", "/\\evil.example", "\\evil.example", "/\t/evil.example", "/\t/[",
    "//device.invalid/x", "/\\device.invalid/x",
    "https://", "https://[",
    "javascript:alert(1)", "ftp://nodered.example/", "mailto:admin@example.invalid", "data:text/html,x",
  ],
};

test("the click URL is judged the same way by the dialogs and by the runtime", () => {
  const fields = [["web-push-config", "clickUrl", "web-push-config.invalid.clickUrl"], ["web-push-send", "url", "web-push-send.invalid.url"]];
  for (const [file, field, textKey] of fields) {
    const { definition } = loadDefinition(file);
    for (const value of CLICK_URLS.valid) {
      assert.equal(accepts(() => parseClickTarget(value, "click URL")), true, `runtime: ${value}`);
      assert.equal(ask(definition, field, value), true, `${file}: ${value}`);
    }
    for (const value of CLICK_URLS.invalid) {
      assert.equal(accepts(() => parseClickTarget(value, "click URL")), false, `runtime: ${value}`);
      assert.equal(ask(definition, field, value), `text of ${textKey}`, `${file}: ${value}`);
    }
  }
});

test("a click URL that comes from elsewhere is only checked as a name", () => {
  // The type that the open dialog shows counts, then the one of the node.
  for (const [dialog, node] of [[{}, { urlType: "msg" }], [{ "#node-input-urlType": "flow" }, { urlType: "str" }]]) {
    const { definition, calls } = loadDefinition("web-push-send", dialog);
    assert.equal(definition.defaults.url.validate.call({ _def: definition, ...node }, "payload.link", {}), "asked Node-RED");
    assert.deepEqual(calls, [{ typeField: "urlType", value: "payload.link" }]);
  }
  // A node saved before there was a choice holds an address.
  const { definition, calls } = loadDefinition("web-push-send");
  assert.equal(ask(definition, "url", "https://nodered.example/"), true);
  assert.notEqual(ask(definition, "url", "payload.link"), true);
  assert.deepEqual(calls, []);
});

test("the list of push services is judged the same way by the dialog and by the runtime", () => {
  const { definition } = loadDefinition("web-push-config");
  for (const [text, valid] of [
    ["", true],
    [" , ", true],
    ["push.example.com", true],
    ["Push.Example.COM, 10.0.0.5:8443; [fd00::1]:8443\npush", true],
    ["https://push.example.com/up?x=1", true],
    ["b\u00fccher.example", true],
    ["*", false],
    ["*.example.com", false],
    ["http://push.example.com", false],
    ["https:/push.example.com", false],
    ["user:secret@push.example.com", false],
    ["push.example.com:99999", false],
    ["push.example.com:", false],
    ["push.example.com, /up", false],
    ["300.1.1.1", false],
  ]) {
    assert.equal(parsePushServices(text).invalid.length === 0, valid, `runtime: ${text}`);
    assert.equal(ask(definition, "pushServices", text), valid || "text of web-push-config.invalid.pushServices", `dialog: ${text}`);
  }
});

test("the length of the history is judged the same way by the dialog and by the runtime", () => {
  const { definition } = loadDefinition("web-push-config");
  assert.equal(definition.defaults.historySize.value, DEFAULT_HISTORY_SIZE);
  for (const [value, valid] of [
    [0, true], ["0", true], ["20", true], [100, true], [" 15 ", true], ["", true],
    ["101", false], ["-1", false], ["2.5", false], ["1e1", false], ["all", false], ["1000", false],
  ]) {
    assert.equal(parseHistorySize(value) !== null, valid, `runtime: ${value}`);
    assert.equal(ask(definition, "historySize", value), valid || "text of web-push-config.invalid.historySize", `dialog: ${value}`);
  }
});

test("a node saved before a field existed is not marked as wrong", () => {
  const config = loadDefinition("web-push-config").definition;
  for (const field of ["clickUrl", "pushServices", "historySize"]) {
    assert.equal(ask(config, field, undefined), true, field);
  }
  assert.equal(ask(loadDefinition("web-push-send").definition, "url", undefined), true);
  const { publicUrl } = loadDefinition("web-push-subscribe").definition.defaults;
  assert.equal(publicUrl.validate(undefined), true);
});

test("the send dialog offers what the runtime knows for a tap, and starts with the list", () => {
  const { tapOpens } = loadDefinition("web-push-send").definition.defaults;
  assert.equal(tapOpens.value, chooseTapTarget("text", undefined));
  const html = fs.readFileSync(path.join(__dirname, "..", "nodes", "web-push-send.html"), "utf8");
  const select = /<select id="node-input-tapOpens">([\s\S]*?)<\/select>/.exec(html)[1];
  const offered = [...select.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(offered, ["list", "url"]);
  for (const choice of offered) {
    assert.equal(chooseTapTarget("text", choice), choice);
    assert.equal(chooseTapTarget({ tapOpens: choice }, undefined), choice);
  }
});

test("the runtime serves every path that the dialog accepts", () => {
  const { path: field } = loadDefinition("web-push-subscribe").definition.defaults;
  for (const value of ["/web-push", "web-push", "/web-push/", "/a/b_c-1", "Push"]) {
    assert.equal(field.validate(value), true, value);
    assert.notEqual(normalizeMountPath(value), null, value);
  }
  for (const value of ["/", "/../admin", "/a//b", "/a b", "/a?b", "/:page", "/*"]) {
    assert.equal(field.validate(value), false, value);
    assert.equal(normalizeMountPath(value), null, value);
  }
});
