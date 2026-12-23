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
// What a choice shows of its options at the width Node-RED gives it (220
// pixels). A longer option is cut off once it is chosen.
const MAX_OPTION_LENGTH = 24;
// What a dialog shows beside a label at the width Node-RED opens it with
// (500 pixels, about 350 of them beside the label). Node-RED opens a dialog
// as wide as its longest line, so a longer text needs a place that wraps it.
const MAX_FREE_TEXT_LENGTH = 40;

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

/**
 * The elements of the dialog of a node, in the order of its template. Each
 * has its tag, its attributes as written, and the elements around it,
 * outermost first.
 */
function templateElements(set) {
  const WITHOUT_END_TAG = ["input", "br", "hr", "img"];
  const template = /<script type="text\/html" data-template-name="[^"]+">([\s\S]*?)<\/script>/.exec(nodeHtml(set))[1];
  const open = [];
  const elements = [];
  for (const [, end, tag, attributes] of template.matchAll(/<(\/?)([a-z0-9]+)\b([^>]*)>/g)) {
    if (end) {
      assert.equal(open.pop()?.tag, tag, `${set.file}.html: </${tag}> closes another element`);
      continue;
    }
    const element = { tag, attributes, around: [...open] };
    elements.push(element);
    if (!WITHOUT_END_TAG.includes(tag)) {
      open.push(element);
    }
  }
  assert.deepEqual(open.map((element) => element.tag), [], `${set.file}.html: elements without an end tag`);
  return elements;
}

/** The declarations of a rule in the style sheet of a node file, or null. */
function styleRule(set, selector) {
  const html = nodeHtml(set);
  const sheet = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  const start = sheet.indexOf(`\n  ${selector} {`);
  return start === -1 ? null : sheet.slice(start + selector.length + 5, sheet.indexOf("}", start)).trim();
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
    // A hint may set the name of a choice as a code term. That one is
    // translated, and has to read as the dialog shows it in this language.
    const choices = templateElements(set)
      .filter(({ tag }) => tag === "option")
      .map(({ attributes }) => /\bdata-i18n="([^"]*)"/.exec(attributes)?.[1]);
    const terms = (texts, key) => sorted(codeTerms(texts.get(key)).map((term) => choices.find((choice) => texts.get(choice) === term) ?? term));
    for (const language of others) {
      const texts = loadCatalog(language, set);
      assert.deepEqual(sorted(texts.keys()), sorted(expected.keys()), `${language}/${set.file}.json`);
      for (const [key, text] of texts) {
        assert.deepEqual(placeholders(text), placeholders(expected.get(key)), `${language}: placeholders of ${key}`);
        assert.deepEqual(terms(texts, key), terms(expected, key), `${language}: code terms of ${key}`);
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
    "web-push-config": ["label.subject", "label.publicKey", "label.privateKey", "label.maxSubscriptions", "label.historySize", "label.clickUrl", "label.pushServices"],
    "web-push-subscribe": ["label.path", "label.publicUrl", "label.title", "label.language", "label.code", "label.maxNewPerHour"],
    "web-push-send": ["label.target", "label.devices", "label.title", "label.url", "label.tapOpens", "label.icon", "label.tag", "label.ttl", "label.urgency", "label.topic"],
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

test("a long text of a dialog stands where it wraps, so that Node-RED does not open the dialog wider than the window", () => {
  // A hint takes the width of the dialog and asks for none of its own
  // ("contain"), and so can any other element. A box of Node-RED
  // ("form-tips") brings its own limit.
  const wraps = (element) => /\bclass="[^"]*\b(web-push-hint|form-tips)\b/.test(element.attributes) || /\bstyle="[^"]*\bcontain: inline-size;/.test(element.attributes);
  const long = [];
  for (const set of NODE_SETS) {
    assert.match(styleRule(set, ".web-push-hint"), /(^|; )contain: inline-size;$/, `${set.file}.html: a hint asks for the width of its text`);
    const catalogs = LANGUAGES.map((language) => loadCatalog(language, set));
    for (const element of templateElements(set)) {
      const spec = /\bdata-i18n="([^"]*)"/.exec(element.attributes);
      // The options of a choice have a test of their own.
      if (!spec || element.tag === "option") {
        continue;
      }
      for (const part of spec[1].split(";")) {
        const [, attribute, key] = /^(?:\[([a-z-]+)\])?(.+)$/.exec(part.trim());
        // A text of Node-RED, or one that is no line of the dialog: a placeholder, a tooltip.
        if (key.includes(":") || (attribute !== undefined && attribute !== "html")) {
          continue;
        }
        const longest = Math.max(...catalogs.map((texts) => String(texts.get(key)).replace(/<[^>]+>/g, "").length));
        if (longest > MAX_FREE_TEXT_LENGTH) {
          long.push(key);
          assert.ok([...element.around, element].some(wraps), `${set.file}.html: ${key} (${longest} characters) makes the dialog wider`);
        }
      }
    }
  }
  // Many hints are that long, so there is something to look at.
  assert.ok(long.length >= 15, `only ${long.length} long texts`);
});

test("what a dialog fills in by itself does not make it wider either", () => {
  const [config, subscribe] = NODE_SETS;
  // The device list, with names that the devices chose.
  assert.match(styleRule(config, ".web-push-config-devices"), /(^|; )contain: inline-size;$/);
  assert.match(styleRule(config, ".web-push-config-device-name"), /(^|; )overflow-wrap: anywhere;$/);
  // The address of the page, as a link or as a pattern.
  const page = styleRule(subscribe, ".web-push-subscribe-page");
  assert.match(page, /(^|; )contain: inline-size;$/);
  assert.match(page, /(^|; )overflow-wrap: anywhere;/);
  assert.equal(templateElements(subscribe).filter((element) => /\bclass="web-push-subscribe-page"/.test(element.attributes)).length, 2);
  // The QR code: as large as it is drawn where there is room, smaller where
  // there is not. A size in the style of the canvas would overrule that.
  assert.match(styleRule(subscribe, "#web-push-subscribe-qr"), /(^|; )max-width: 100%; height: auto;$/);
  assert.doesNotMatch(nodeHtml(subscribe), /canvas\.style\b/);
});

test("the hint of the address promises the address of the editor only to an editor with HTTPS", () => {
  // An empty Address field stands for the address of the editor, but only
  // where the editor was loaded over HTTPS (editorBase). The hint below the
  // field therefore has two versions, and the script shows the one that is
  // true in the editor at hand. Until 0.7.0 the hint promised the address of
  // the editor to every editor, and one without HTTPS showed no link.
  const subscribe = NODE_SETS[1];
  const html = nodeHtml(subscribe);
  const elements = templateElements(subscribe);
  const versions = [
    ["web-push-subscribe.hint.publicUrlEditor", "web-push-subscribe-address-editor", "!=="],
    ["web-push-subscribe.hint.publicUrlNeeded", "web-push-subscribe-address-needed", "==="],
  ];
  const hints = new Set();
  for (const [key, id, comparison] of versions) {
    const element = elements.find((candidate) => candidate.attributes.includes(`data-i18n="${key}"`));
    assert.ok(element, `${key} is not in the dialog`);
    assert.match(element.around.at(-1).attributes, /\bclass="web-push-hint"/, `${key} is not a hint`);
    hints.add(element.around.at(-1));
    assert.ok(element.attributes.includes(`id="${id}"`), `${key} has another id`);
    // Neither version shows before the script has looked at the editor.
    assert.match(element.attributes, /\bstyle="display: none;"/, `${key} shows without the script`);
    assert.equal(count(html, new RegExp(`\\$\\("#${id}"\\)\\.toggle\\(`, "g")), 1, `${id} is shown in more than one place`);
    assert.ok(html.includes(`$("#${id}").toggle(editorBase() ${comparison} null);`), `${id} does not follow the editor`);
  }
  assert.equal(hints.size, 1, "the versions are not in the hint of one field");
  // The same rule decides whether the row Page takes the address of the editor.
  assert.match(html, /function editorBase\(\) \{\n {4}return window\.location\.protocol === "https:" \? window\.location\.origin : null;\n {2}\}/);
  assert.match(html, /const base = typed === "" \? editorBase\(\) : publicBase\(typed\);/);
  // An editor without HTTPS promises nothing for an empty field and asks for
  // an HTTPS address, and the help of the field says what such an editor shows.
  const withoutHttps = { "en-US": /\bwithout\s+HTTPS\b/, de: /\bohne\s+HTTPS\b/ };
  assert.deepEqual(Object.keys(withoutHttps), LANGUAGES);
  for (const language of LANGUAGES) {
    const texts = loadCatalog(language, subscribe);
    assert.match(texts.get("web-push-subscribe.hint.publicUrlEditor"), /editor/i, language);
    assert.doesNotMatch(texts.get("web-push-subscribe.hint.publicUrlNeeded"), /editor/i, language);
    assert.match(texts.get("web-push-subscribe.hint.publicUrlNeeded"), /\bHTTPS\b/, language);
    const label = texts.get("web-push-subscribe.label.publicUrl");
    const entry = new RegExp(`<dt[^>]*>${label} <span[^>]*>[^<]*</span></dt>\\s*<dd>([\\s\\S]*?)</dd>`).exec(read(helpPath(language, subscribe)));
    assert.ok(entry, `${language}: the help has no entry for ${label}`);
    assert.match(entry[1], withoutHttps[language], `${language}: the help of ${label} says nothing about an editor without HTTPS`);
  }
});

test("a choice with a long option is as wide as the text fields, so that the option is not cut off", () => {
  const widened = [];
  for (const set of NODE_SETS) {
    for (const [, attributes, body] of nodeHtml(set).matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
      const id = /\bid="([^"]+)"/.exec(attributes)[1];
      // An option carries its text, or the key of a text in every language.
      const texts = [...body.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)].flatMap(([, optionAttributes, text]) => {
        const key = /data-i18n="([^"]+)"/.exec(optionAttributes);
        return key ? LANGUAGES.map((language) => loadCatalog(language, set).get(key[1])) : [text];
      });
      assert.ok(texts.length > 0, `${set.file}.html: #${id} has no options`);
      for (const text of texts) {
        assert.ok(typeof text === "string" && text.trim() !== "", `${set.file}.html: an option of #${id} has no text`);
      }
      const longest = Math.max(...texts.map((text) => text.length));
      if (longest > MAX_OPTION_LENGTH) {
        widened.push(id);
        assert.match(attributes, /\bstyle="width: 70%;"/, `${set.file}.html: #${id} cuts off an option of ${longest} characters`);
      }
    }
  }
  // The language of the page and the action of the devices node.
  assert.deepEqual(widened, ["node-input-language", "node-input-action"]);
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

test("README lists every label it names that the German editor shows under another name", () => {
  const readme = read(rootDir, "README.md");
  const start = readme.indexOf("\n## Languages\n");
  const end = readme.indexOf("\n## Nodes\n");
  const listed = new Set([...readme.slice(start, end).matchAll(/^\| ([^|]+) \| ([^|]+) \|$/gm)].slice(2).flatMap((match) => match[1].split(", ")));

  // The German texts of every label, button and choice, by the English text.
  const german = new Map();
  for (const set of NODE_SETS) {
    const translated = loadCatalog("de", set);
    for (const [key, text] of loadCatalog("en-US", set)) {
      german.set(text, [...(german.get(text) || []), translated.get(key)]);
    }
  }

  // The README sets the labels of fields and buttons in bold and the choices
  // of a field in italics. A line break inside such a name is only layout.
  const text = `${readme.slice(0, start)}\n${readme.slice(end)}`.replace(/\s+/g, " ");
  const named = new Set([...text.matchAll(/\*\*([^*]+)\*\*|(?<![*\w])\*(?![* ])([^*]+?)(?<! )\*(?![*\w])/g)].map((match) => match[1] || match[2]));
  let checked = 0;
  for (const name of named) {
    if ((german.get(name) || []).some((translation) => translation !== name)) {
      assert.ok(listed.has(name), `"${name}" has another name in the German editor and is missing in the table`);
      checked += 1;
    }
  }
  assert.ok(checked >= 30, `${checked} names of the README are labels of the editor`);
});
