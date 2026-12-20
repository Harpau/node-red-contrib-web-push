"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  APPLE_TOUCH_ICON,
  ICON_SVG,
  MANIFEST_ICONS,
  PNG_ICONS,
  renderIndexHtml,
  renderManifest,
} = require("../lib/client-assets");
const { readPng } = require("./helpers/png");

const rootDir = path.resolve(__dirname, "..");
const iconDir = path.join(rootDir, "lib", "icons");
const readIconFile = (file, encoding) => fs.readFileSync(path.join(iconDir, file), encoding);

// "fillsSquare": a home screen cuts its own shape out of the icon. The other
// files are shown as they are and bring their own rounded corners.
const PNG_FILES = {
  "apple-touch-icon.png": { size: 180, fillsSquare: true },
  "icon-192.png": { size: 192, fillsSquare: false },
  "icon-512.png": { size: 512, fillsSquare: false },
  "icon-maskable-512.png": { size: 512, fillsSquare: true },
};

// Parts of the drawing, as fractions of the icon size, and their colors.
const PARTS = {
  "red background at the top": { at: [0.5, 0.04], color: [239, 81, 59] },
  "darker red at the bottom": { at: [0.5, 0.96], color: [147, 2, 2] },
  "white bell in the middle": { at: [0.5, 0.5], color: [255, 240, 237] },
  "golden dot at the upper right": { at: [0.6725, 0.302], color: [255, 201, 56] },
  "no second dot at the upper left": { at: [0.3275, 0.302], color: [212, 49, 42] },
};

function pixelAt(png, [x, y]) {
  return png.pixel(Math.min(png.width - 1, Math.round(x * png.width)), Math.min(png.height - 1, Math.round(y * png.height)));
}

function assertColor(actual, expected, message) {
  const far = expected.some((value, channel) => Math.abs(actual[channel] - value) > 8);
  assert.equal(far, false, `${message}: rgb(${actual.slice(0, 3)}) instead of about rgb(${expected})`);
}

test("the PNG icons belong to the current icon.svg", () => {
  // Line endings do not count, so a checkout with CRLF gives the same result.
  const svg = readIconFile("icon.svg", "utf8").replace(/\r\n/g, "\n");
  const expected = crypto.createHash("sha256").update(svg, "utf8").digest("hex");

  const files = fs.readdirSync(iconDir).filter((file) => file.endsWith(".png")).sort();
  assert.deepEqual(files, Object.keys(PNG_FILES).sort());
  for (const file of files) {
    assert.equal(readPng(readIconFile(file)).text["Source-SHA256"], expected, `${file} is older than icon.svg: run "npm run icons"`);
  }

  // scripts/render-icons.js makes the files that fill the square by setting this radius to 0.
  assert.equal(svg.split('rx="115"').length, 2);
});

test("each icon has the size, the shape and the drawing its place expects", () => {
  for (const [file, { size, fillsSquare }] of Object.entries(PNG_FILES)) {
    const png = readPng(readIconFile(file));
    assert.deepEqual([png.width, png.height], [size, size], file);

    const last = size - 1;
    const corners = [[0, 0], [last, 0], [0, last], [last, last]].map(([x, y]) => png.pixel(x, y));
    if (fillsSquare) {
      // No alpha channel at all: iOS shows transparent parts of an icon in black.
      assert.equal(png.channels, 3, file);
      assertColor(corners[0], [242, 85, 61], `${file}, upper left corner`);
      assertColor(corners[3], [143, 0, 0], `${file}, lower right corner`);
    } else {
      assert.equal(png.channels, 4, file);
      assert.deepEqual(corners.map((pixel) => pixel[3]), [0, 0, 0, 0], `${file}: transparent corners`);
    }

    for (const [part, { at, color }] of Object.entries(PARTS)) {
      const pixel = pixelAt(png, at);
      assert.equal(pixel[3], 255, `${file}, ${part}: opaque`);
      assertColor(pixel, color, `${file}, ${part}`);
    }
  }
});

test("the page carries the home screen icon for iOS itself", () => {
  const html = renderIndexHtml({ title: "Workshop Alerts", language: "en", publicKey: "public-key" });
  const links = html.match(/<link rel="apple-touch-icon"[^>]*>/g);
  assert.equal(links.length, 1);

  // A data URL needs no request, so the icon also arrives behind a login.
  const parts = links[0].match(/^<link rel="apple-touch-icon" sizes="(\d+x\d+)" href="data:image\/png;base64,([A-Za-z0-9+/]+=*)">$/);
  assert.ok(parts, links[0].slice(0, 120));
  const embedded = Buffer.from(parts[2], "base64");
  assert.ok(embedded.equals(readIconFile("apple-touch-icon.png")));
  assert.ok(embedded.equals(APPLE_TOUCH_ICON));
  const png = readPng(embedded);
  assert.equal(parts[1], `${png.width}x${png.height}`);

  // It travels with every request for the page.
  assert.ok(embedded.length < 10_000, `the embedded icon has ${embedded.length} bytes`);
});

test("the manifest names icons that are served and are what it says", () => {
  const { icons } = JSON.parse(renderManifest({ title: "Workshop Alerts" }));
  assert.deepEqual(icons, MANIFEST_ICONS);
  assert.deepEqual(icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`), ["192x192 any", "512x512 any", "512x512 maskable"]);
  assert.deepEqual(Object.keys(PNG_ICONS), icons.map(({ src }) => src));

  for (const { src, sizes, type, purpose } of icons) {
    // A plain file name: the browser resolves it against the manifest, below any path.
    assert.match(src, /^[a-z0-9-]+\.png$/);
    assert.equal(type, "image/png", src);
    assert.ok(PNG_ICONS[src].equals(readIconFile(src)), src);
    const png = readPng(PNG_ICONS[src]);
    assert.equal(sizes, `${png.width}x${png.height}`, src);
    assert.equal(PNG_FILES[src].fillsSquare, purpose === "maskable", src);
  }
});

test("the SVG icon is the drawing itself and needs nothing from outside", () => {
  assert.equal(ICON_SVG, readIconFile("icon.svg", "utf8"));
  assert.match(ICON_SVG, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512">/);
  // The page's Content-Security-Policy would refuse scripts and foreign files anyway.
  assert.doesNotMatch(ICON_SVG.replace('xmlns="http://www.w3.org/2000/svg"', ""), /<script|href=|https?:|data:/i);
});

test("the package ships the icon files, and the script that renders them stays in the repository", () => {
  const { files, scripts } = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  assert.ok(files.includes("lib"));
  assert.equal(files.includes("scripts"), false);
  assert.equal(scripts.icons, "node scripts/render-icons.js");
  assert.ok(fs.existsSync(path.join(rootDir, "scripts", "render-icons.js")));
});
