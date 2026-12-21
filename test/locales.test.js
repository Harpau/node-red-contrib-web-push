"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

// The texts of the editor: one catalog and one help file per node and
// language under nodes/locales. Node-RED loads them by file name, so a typo
// in a key or a missing file shows up only as a raw key or an empty help in
// the editor. These tests find that without an editor.

const rootDir = path.resolve(__dirname, "..");
const nodesDir = path.join(rootDir, "nodes");
// The first language is the one the others are compared with. Node-RED falls
// back to "en-US" for every language that has no files.
const LANGUAGES = ["en-US", "de"];
const NODE_SETS = [
  { file: "web-push-config", type: "web-push config" },
  { file: "web-push-subscribe", type: "web-push subscribe" },
  { file: "web-push-send", type: "web-push send" },
  { file: "web-push-devices", type: "web-push devices" },
];
// i18next reads these names as options of a lookup, not as values for the text.
const RESERVED_PLACEHOLDERS = ["count", "context", "defaultValue", "replace", "lng", "lngs", "ns", "postProcess", "returnObjects"];
// Terms of the Web Push protocol and of Node-RED that every language keeps.
const SAME_IN_EVERY_LANGUAGE = [
  "web-push-config.error.http",
  "web-push-config.label.subject",
  "web-push-devices.label.config",
  "web-push-send.label.config",
  "web-push-send.label.tag",
  "web-push-send.label.topic",
  "web-push-send.label.ttl",
  "web-push-send.label.urgency",
  "web-push-send.target.msg",
  "web-push-subscribe.label.config",
];
// What fits into the help sidebar at its default width (315 pixels) without
// being cut off: Node-RED does not wrap code terms and property names.
const MAX_CODE_LENGTH = 32;
const MAX_PROPERTY_NAME_LENGTH = 24;

const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const nodeHtml = (set) => read(nodesDir, `${set.file}.html`);
const catalogPath = (language, set) => path.join(nodesDir, "locales", language, `${set.file}.json`);
const helpPath = (language, set) => path.join(nodesDir, "locales", language, `${set.file}.html`);

/** The texts of a catalog by their full key, such as "web-push-send.label.title". */
function loadCatalog(language, set) {
  const texts = new Map();
  const walk = (value, key) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [name, child] of Object.entries(value)) {
        walk(child, key ? `${key}.${name}` : name);
      }
    } else {
      texts.set(key, value);
    }
  };
  walk(JSON.parse(fs.readFileSync(catalogPath(language, set), "utf8")), "");
  return texts;
}

const sorted = (list) => [...list].sort();
const placeholders = (text) => sorted([...text.matchAll(/__([A-Za-z0-9]+)__/g)].map((match) => match[1]));
const decodeEntities = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
const codeTerms = (html) => [...html.matchAll(/<code>([\s\S]*?)<\/code>/g)].map((match) => decodeEntities(match[1].replace(/\s+/g, " ").trim()));
const count = (text, pattern) => (text.match(pattern) || []).length;

/**
 * The keys a node file uses, by how the text is inserted: "html" for
 * data-i18n="[html]key", "text" for every other use in the template and for
 * the calls in the script.
 */
function usedKeys(set) {
  const html = nodeHtml(set);
  const keys = new Map();
  const note = (key, kind) => {
    assert.ok(!keys.has(key) || keys.get(key) === kind, `${set.file}: ${key} is inserted as HTML and as text`);
    keys.set(key, kind);
  };
  for (const match of html.matchAll(/data-i18n="([^"]*)"/g)) {
    for (const part of match[1].split(";")) {
      const [, attribute, key] = /^(?:\[([a-z-]+)\])?(.+)$/.exec(part.trim());
      // A key with a namespace of its own belongs to Node-RED, such as "node-red:common.label.name".
      if (!key.includes(":")) {
        note(key, attribute === "html" ? "html" : "text");
      }
    }
  }
  // tr("devices.none") is the helper of a dialog that adds the name of the node set.
  for (const match of html.matchAll(/\btr\(\s*"([^"]+)"/g)) {
    note(`${set.file}.${match[1]}`, "text");
  }
  // this._("web-push-send.output.sent"), but not the helper itself: node._("web-push-config." + key).
  for (const match of html.matchAll(/\._\(\s*"([^"]+)"\s*[,)]/g)) {
    note(match[1], "text");
  }
  return keys;
}

test("every node has a catalog and a help file in every language", () => {
  for (const language of LANGUAGES) {
    for (const set of NODE_SETS) {
      assert.ok(fs.existsSync(catalogPath(language, set)), `${language}/${set.file}.json`);
      assert.ok(fs.existsSync(helpPath(language, set)), `${language}/${set.file}.html`);
    }
    // Nothing else: Node-RED would not load a file with another name.
    const expected = sorted(NODE_SETS.flatMap((set) => [`${set.file}.html`, `${set.file}.json`]));
    assert.deepEqual(sorted(fs.readdirSync(path.join(nodesDir, "locales", language))), expected, language);
  }
  assert.deepEqual(sorted(fs.readdirSync(path.join(nodesDir, "locales"))), sorted(LANGUAGES));
  // The package ships the folder "nodes" as a whole, and with it these files.
  assert.ok(JSON.parse(read(rootDir, "package.json")).files.includes("nodes"));
  assert.equal(fs.existsSync(path.join(rootDir, ".npmignore")), false);
});

test("a catalog holds one namespace, named like its file, and only texts", () => {
  for (const language of LANGUAGES) {
    for (const set of NODE_SETS) {
      const raw = JSON.parse(fs.readFileSync(catalogPath(language, set), "utf8"));
      assert.deepEqual(Object.keys(raw), [set.file], `${language}/${set.file}.json`);
      for (const [key, text] of loadCatalog(language, set)) {
        assert.equal(typeof text, "string", `${language}: ${key}`);
        assert.ok(text.length > 0, `${language}: ${key} is empty`);
        assert.equal(text, text.trim(), `${language}: ${key} has white space around it`);
      }
    }
  }
});

test("every language has the same keys, placeholders and code terms", () => {
  const [reference, ...others] = LANGUAGES;
  for (const set of NODE_SETS) {
    const expected = loadCatalog(reference, set);
    for (const language of others) {
      const texts = loadCatalog(language, set);
      assert.deepEqual(sorted(texts.keys()), sorted(expected.keys()), `${language}/${set.file}.json`);
      for (const [key, text] of texts) {
        assert.deepEqual(placeholders(text), placeholders(expected.get(key)), `${language}: placeholders of ${key}`);
        assert.deepEqual(sorted(codeTerms(text)), sorted(codeTerms(expected.get(key))), `${language}: code terms of ${key}`);
      }
    }
  }
});

test("every text is translated, except the terms that every language keeps", () => {
  const [reference, ...others] = LANGUAGES;
  for (const language of others) {
    const same = [];
    for (const set of NODE_SETS) {
      const expected = loadCatalog(reference, set);
      for (const [key, text] of loadCatalog(language, set)) {
        if (text === expected.get(key)) {
          same.push(key);
        }
      }
    }
    assert.deepEqual(sorted(same), sorted(SAME_IN_EVERY_LANGUAGE), language);
  }
});

test("no placeholder has a name that i18next takes as an option", () => {
  for (const language of LANGUAGES) {
    for (const set of NODE_SETS) {
      for (const [key, text] of loadCatalog(language, set)) {
        for (const name of placeholders(text)) {
          assert.ok(!RESERVED_PLACEHOLDERS.includes(name), `${language}: ${key} uses __${name}__`);
        }
      }
    }
  }
});

test("the translation library of the editor never gets a value such as a device name", () => {
  // A dialog fills the placeholders of a text itself and hands i18next only
  // the placeholders. i18next would search a value for its own syntax, and
  // the version in Node-RED 4.0 then fills in the wrong place.
  for (const set of NODE_SETS) {
    const calls = [...nodeHtml(set).matchAll(/\._\(([^()]*)\)/g)].map((match) => match[1].trim());
    assert.ok(calls.length > 0, set.file);
    for (const call of calls) {
      const oneText = /^"[^"]+"$/.test(call);
      const helper = call === `"${set.file}." + key` || call === `"${set.file}." + key, placeholders`;
      assert.ok(oneText || helper, `${set.file}.html: ._(${call})`);
    }
  }
  assert.match(nodeHtml(NODE_SETS[0]), /placeholders\[name\] = "__" \+ name \+ "__";/);
});

test("a dialog uses every key of its catalog, and no key that is missing", () => {
  for (const set of NODE_SETS) {
    const used = usedKeys(set);
    assert.ok(used.size > 0, set.file);
    for (const language of LANGUAGES) {
      assert.deepEqual(sorted(used.keys()), sorted(loadCatalog(language, set).keys()), `${language}/${set.file}`);
    }
  }
});

test("only texts that are inserted as HTML contain markup", () => {
  for (const set of NODE_SETS) {
    const used = usedKeys(set);
    for (const language of LANGUAGES) {
      for (const [key, text] of loadCatalog(language, set)) {
        if (used.get(key) === "html") {
          // Nothing but code terms: a hint is a sentence, not a layout.
          assert.equal(text.replace(/<\/?code>/g, "").includes("<"), false, `${language}: ${key}`);
        } else {
          assert.equal(/[<>]/.test(text), false, `${language}: ${key} has markup but is inserted as text`);
        }
      }
    }
  }
});

test("the help of a node is in the language files, once per language, and not in the node file", () => {
  for (const set of NODE_SETS) {
    // Help in the node file counts as English help, and Node-RED then
    // ignores locales/en-US/<file>.html.
    assert.equal(nodeHtml(set).includes("data-help-name"), false, `${set.file}.html`);
    for (const language of LANGUAGES) {
      const help = read(helpPath(language, set));
      assert.equal(count(help, /<script /g), 1, `${language}/${set.file}.html`);
      assert.ok(help.startsWith(`<script type="text/html" data-help-name="${set.type}">\n`), `${language}/${set.file}.html`);
      assert.ok(help.trimEnd().endsWith("</script>"), `${language}/${set.file}.html`);
      assert.equal(count(help, /<\/script>/g), 1, `${language}/${set.file}.html`);
    }
  }
});

test("the help has the same structure and the same code terms in every language", () => {
  const [reference, ...others] = LANGUAGES;
  const structure = (help) => ({
    tags: Object.fromEntries(["h3", "dl", "dt", "dd", "ul", "ol", "li", "p", "b", "i", "br"].map((tag) => [tag, count(help, new RegExp(`<${tag}[ >]`, "g"))])),
    optional: count(help, /<dt class="optional">/g),
    types: [...help.matchAll(/<span class="property-type">([^<]*)<\/span>/g)].map((match) => match[1]),
    codeTerms: sorted(codeTerms(help)),
  });
  for (const set of NODE_SETS) {
    const expected = structure(read(helpPath(reference, set)));
    assert.ok(expected.tags.h3 >= 2 && expected.codeTerms.length > 0, set.file);
    for (const language of others) {
      assert.deepEqual(structure(read(helpPath(language, set))), expected, `${language}/${set.file}.html`);
    }
  }
});

test("code terms and property names of the help fit the default width of the sidebar", () => {
  for (const set of NODE_SETS) {
    for (const language of LANGUAGES) {
      const help = read(helpPath(language, set));
      for (const term of codeTerms(help)) {
        assert.ok(term.length <= MAX_CODE_LENGTH, `${language}/${set.file}.html: "${term}" has ${term.length} characters`);
      }
      for (const match of help.matchAll(/<dt[^>]*>([^<]*)</g)) {
        const name = decodeEntities(match[1]).trim();
        assert.ok(name.length <= MAX_PROPERTY_NAME_LENGTH, `${language}/${set.file}.html: "${name}" has ${name.length} characters`);
      }
    }
  }
});

test("the help names the fields of a dialog by their labels", () => {
  // The labels of the fields that the help explains under "Properties".
  const PROPERTIES = {
    "web-push-config": ["label.subject", "label.publicKey", "label.privateKey", "label.maxSubscriptions", "label.endpoints"],
    "web-push-subscribe": ["label.path", "label.title", "label.language", "label.code", "label.maxNewPerHour"],
    "web-push-send": ["label.target", "label.devices", "label.title", "label.url", "label.icon", "label.tag", "label.ttl", "label.urgency", "label.topic"],
    "web-push-devices": ["label.action"],
  };
  for (const set of NODE_SETS) {
    for (const language of LANGUAGES) {
      const texts = loadCatalog(language, set);
      const help = read(helpPath(language, set));
      const properties = help.slice(0, help.indexOf("</dl>"));
      const names = [...properties.matchAll(/<dt[^>]*>([^<]*)</g)].map((match) => decodeEntities(match[1]).trim());
      assert.deepEqual(names, PROPERTIES[set.file].map((key) => texts.get(`${set.file}.${key}`)), `${language}/${set.file}.html`);
    }
  }
});

test("the hints below the fields look the same in all four dialogs", () => {
  const rules = NODE_SETS.map((set) => {
    const html = nodeHtml(set);
    const rule = /\n {2}\.web-push-hint \{[^}]*\}\n {2}\.web-push-hint code \{[^}]*\}\n/.exec(html);
    assert.ok(rule, `${set.file}.html has no hint style`);
    assert.ok(html.includes('class="web-push-hint"'), `${set.file}.html has no hint`);
    return rule[0];
  });
  assert.equal(new Set(rules).size, 1);
});

test("the server texts that the device list translates are the ones the server sends", () => {
  const html = nodeHtml(NODE_SETS[0]);
  const start = html.indexOf("const serverError = function(text) {");
  assert.notEqual(start, -1);
  const body = html.slice(start, html.indexOf("default:", start));
  const cases = [...body.matchAll(/case "([^"]+)":/g)].map((match) => match[1]);
  assert.equal(cases.length, 4);
  const runtime = read(nodesDir, "web-push-config.js");
  for (const text of cases) {
    assert.ok(runtime.includes(`"${text}"`), text);
  }
});

test("README lists the German labels as the German editor shows them", () => {
  const readme = read(rootDir, "README.md");
  const section = readme.slice(readme.indexOf("\n## Languages\n"), readme.indexOf("\n## Nodes\n"));
  const rows = [...section.matchAll(/^\| ([^|]+) \| ([^|]+) \|$/gm)].map((match) => [match[1], match[2]]).slice(2);
  assert.ok(rows.length >= 10, "the table of labels");

  // Every label of every dialog, in both languages.
  const [english, german] = LANGUAGES.map((language) => NODE_SETS.flatMap((set) => [...loadCatalog(language, set)]));
  const pairs = new Set(english.map(([key, text], index) => {
    assert.equal(german[index][0], key);
    return `${text}\n${german[index][1]}`;
  }));
  let checked = 0;
  for (const [englishCell, germanCell] of rows) {
    const englishLabels = englishCell.split(", ");
    const germanLabels = germanCell.split(", ");
    assert.equal(germanLabels.length, englishLabels.length, englishCell);
    englishLabels.forEach((label, index) => {
      assert.ok(pairs.has(`${label}\n${germanLabels[index]}`), `${label} is not "${germanLabels[index]}" in the German editor`);
      checked += 1;
    });
  }
  assert.ok(checked >= 20, "labels in the table");
});
