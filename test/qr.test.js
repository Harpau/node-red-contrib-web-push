"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { encode } = require("../resources/qr.js");
const { capacityBytes, readQr } = require("./helpers/qr-reader");

// The QR code in the dialog of the subscribe node comes from resources/qr.js.
// A symbol that looks right and cannot be scanned would only show on a phone,
// so these tests read every symbol back with a reader of their own
// (test/helpers/qr-reader.js), which shares neither code nor tables with the
// encoder.

/** A text of this many characters, the same on every run. */
function textOf(length, salt = 1) {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?#[]@!$&'()*+,;=%";
  let state = (length * 2654435761 + salt * 40503) >>> 0;
  let text = "";
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    text += alphabet[(state >>> 16) % alphabet.length];
  }
  return text;
}

function fingerprint(code) {
  const picture = code.modules.map((row) => row.map((dark) => (dark ? "1" : "0")).join("")).join("\n");
  return crypto.createHash("sha256").update(picture).digest("hex");
}

test("every size of symbol holds the shortest and the longest text that needs it", () => {
  for (let version = 1; version <= 40; version += 1) {
    for (const length of [capacityBytes(version - 1) + 1, capacityBytes(version)]) {
      const text = textOf(length);
      const code = encode(text);
      assert.equal(code.version, version, `${length} bytes`);
      assert.equal(code.size, 4 * version + 17);
      assert.equal(code.modules.length, code.size);
      const read = readQr(code.modules);
      assert.equal(read.text, text, `version ${version}, ${length} bytes`);
      assert.equal(read.mask, code.mask);
    }
  }
});

test("the address of a subscription page fits a small symbol", () => {
  const address = "https://nodered.example.com/push/";
  const code = encode(address);
  assert.equal(code.version, 3);
  assert.equal(code.size, 29);
  assert.equal(readQr(code.modules).text, address);
});

test("the empty text is a symbol too", () => {
  const code = encode("");
  assert.equal(code.version, 1);
  assert.deepEqual(readQr(code.modules).bytes, []);
});

test("text outside ASCII is written as UTF-8", () => {
  const text = "Grüße aus München – 通知 🔔";
  const read = readQr(encode(text).modules);
  assert.equal(read.text, text);
  assert.deepEqual(read.bytes, [...Buffer.from(text, "utf8")]);
});

test("half of a surrogate pair becomes the replacement character", () => {
  assert.equal(readQr(encode("a\ud83db").modules).text, "a\ufffdb");
  assert.equal(readQr(encode("\udd14").modules).text, "\ufffd");
});

test("a text that no symbol holds gives null", () => {
  assert.equal(capacityBytes(40), 2331);
  assert.equal(encode("a".repeat(2331)).version, 40);
  assert.equal(encode("a".repeat(2332)), null);
  // Bytes count, not characters.
  assert.equal(encode("ü".repeat(1165)).version, 40);
  assert.equal(encode("ü".repeat(1166)), null);
});

test("each of the eight masks is in use and is read back", () => {
  const seen = new Set();
  for (let salt = 1; salt <= 400 && seen.size < 8; salt += 1) {
    const text = textOf(10 + (salt % 60), salt);
    const code = encode(text);
    const read = readQr(code.modules);
    assert.equal(read.text, text);
    assert.equal(read.mask, code.mask);
    seen.add(code.mask);
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test("the symbols stay the same from one release to the next", () => {
  // Fingerprints of symbols that were compared module by module with another
  // encoder and read by two other readers. A change here is a change of what
  // people scan: check the new symbols the same way before replacing these.
  const expected = [
    ["", 1, 3, "c30ac51df3031a0d4219aac58b58f0b82efbdb32354c067967ff9db149b16f61"],
    ["https://nodered.example.com/push/", 3, 2, "7b00cde5ad95bdeb31f0cc0f00800c2c24891ebdcf56664e0c7876e159fb49cb"],
    ["https://nodered.example.com/prefix/api/web-push/", 4, 2, "6035dd8dd61ca81a0e617734d1d1dcf4465d7d2afffb1723d27203562cdd92f9"],
    ["Grüße aus München – 通知 🔔", 3, 3, "ed7287d4d61ddd00b62581ddc939a0cc0339ae4cce3813dab1fa9fe119c03bb8"],
    ["a".repeat(300), 13, 1, "48dd11bfa68b09ee0e3bd2b91e4f9db5d33165dbd45e2fe82349fabef2889e8f"],
  ];
  for (const [text, version, mask, sha256] of expected) {
    const code = encode(text);
    assert.equal(code.version, version, text);
    assert.equal(code.mask, mask, text);
    assert.equal(fingerprint(code), sha256, text);
  }
});

test("each rule of the mask choice decides the mask of one of these addresses", () => {
  // The mask of a symbol is the one that makes it easiest to read, by the
  // rules of the standard. Each address below gets another mask as soon as
  // one of the rules is taken back: runs of one colour, from five modules on
  // and more the longer they are; squares of one colour; what looks like a
  // finder pattern, read in either direction; the share of dark modules; and
  // of two masks with the same score the first. Like the symbols above, these
  // were compared with another encoder and read by two other readers.
  const expected = [
    ["https://nodered.example.com/push-1/", 3, 1, "0c3a11aba4a133245036623bc18119f95bc1ea597791e0b7731f36e0919611ad"],
    ["https://nodered.example.com/push-2/", 3, 1, "c6059eccd2d3ca147fa75c616f2aaa7fe66e6a0f4a23751f299bf68f03572570"],
    ["https://nodered.example.com/push-4/", 3, 1, "10e9cd21051fb89e1947c0666053850ae1d589be56df83854f32a56689e5f8b7"],
    ["https://nodered.example.com/push-8/", 3, 3, "8af0a1e652bb99f6f4037c921d852300f22e4371381dc94b816a2b29b5eaae8d"],
    ["https://nodered.example.com/push-16/", 3, 3, "2aab2f85acceb1eae51b15d66d64645f79ff108e5ae8eaddcf4cee00f02689e3"],
    ["https://nodered.example.com/push-2361/", 3, 6, "7d5c3ad3e6b2331220b2384d139fcd556eac1580543632c050f36d57fdeb0acd"],
  ];
  for (const [text, version, mask, sha256] of expected) {
    const code = encode(text);
    assert.equal(code.version, version, text);
    assert.equal(code.mask, mask, text);
    assert.equal(fingerprint(code), sha256, text);
    assert.equal(readQr(code.modules).text, text);
  }
});

test("the reader of these tests notices a damaged symbol", () => {
  const code = encode("https://nodered.example.com/push/");
  const size = code.size;
  // A module of the data, of a finder pattern, of the timing pattern, of the
  // format information, of an alignment pattern, and the last module placed.
  for (const [row, col] of [[size - 1, size - 1], [0, 0], [6, 10], [8, 2], [22, 22], [size - 1, 0], [12, 17]]) {
    const damaged = code.modules.map((line) => line.slice());
    damaged[row][col] = !damaged[row][col];
    assert.throws(() => readQr(damaged), assert.AssertionError, `module ${row},${col}`);
  }
  assert.throws(() => readQr(code.modules.slice(1)), assert.AssertionError);
});

test("the file runs in a browser, where there is no module system", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "resources", "qr.js"), "utf8");
  const page = { self: {} };
  vm.runInNewContext(source, page);
  assert.deepEqual(Object.keys(page.self), ["WebPushQr"]);
  // The new context has nothing but the language itself: no require, no
  // Buffer, no window. A long text takes the path of the larger symbols too.
  for (const text of ["https://nodered.example.com/push/", textOf(400), "x".repeat(2332)]) {
    // An object of another context: compare the content, not the prototypes.
    assert.equal(JSON.stringify(page.self.WebPushQr.encode(text)), JSON.stringify(encode(text)));
  }
});
