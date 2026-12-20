"use strict";

// Renders the PNG icons of the subscription app from lib/icons/icon.svg.
//
// Run it after every change to icon.svg:
//
//   npm run icons
//
// It needs Playwright with Chromium, which is deliberately no dependency of
// this package: the PNG files are committed, and nothing else needs a browser.
// test/icons.test.js fails as long as the PNG files do not belong to the
// current icon.svg.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const ICON_DIR = path.join(__dirname, "..", "lib", "icons");
const SOURCE_FILE = path.join(ICON_DIR, "icon.svg");

// The drawing has rounded corners for places that show it as it is, such as a
// browser tab. Home screens cut their own shape out of the icon, so the files
// for them fill the whole square.
const ROUNDED_CORNERS = 'rx="115"';
const SQUARE_CORNERS = 'rx="0"';

const TARGETS = Object.freeze([
  { file: "apple-touch-icon.png", size: 180, fullBleed: true },
  { file: "icon-192.png", size: 192, fullBleed: false },
  { file: "icon-512.png", size: 512, fullBleed: false },
  { file: "icon-maskable-512.png", size: 512, fullBleed: true },
]);

// Chromium dithers gradients, and that noise makes a PNG several times as
// large. Drawn four times as large and averaged, the noise is gone.
const OVERSAMPLING = 4;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SOURCE_HASH_KEYWORD = "Source-SHA256";

/** The same on every system, whatever line endings the checkout uses. */
function sourceHash(svg) {
  return crypto.createHash("sha256").update(svg.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

// Runs in the browser. Returns the pixels as RGBA, row by row, in base64.
async function renderInPage({ svgBase64, size, oversampling }) {
  const large = size * oversampling;
  const image = new Image();
  image.src = `data:image/svg+xml;base64,${svgBase64}`;
  await image.decode();

  const canvas = document.createElement("canvas");
  canvas.width = large;
  canvas.height = large;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0, large, large);
  const source = context.getImageData(0, 0, large, large).data;

  // Colors are weighted with their opacity, so the transparent corners do not
  // darken the edge.
  const pixels = new Uint8Array(size * size * 4);
  const samples = oversampling * oversampling;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let dy = 0; dy < oversampling; dy += 1) {
        let index = ((y * oversampling + dy) * large + x * oversampling) * 4;
        for (let dx = 0; dx < oversampling; dx += 1, index += 4) {
          const opacity = source[index + 3];
          red += source[index] * opacity;
          green += source[index + 1] * opacity;
          blue += source[index + 2] * opacity;
          alpha += opacity;
        }
      }
      const target = (y * size + x) * 4;
      if (alpha > 0) {
        pixels[target] = Math.round(red / alpha);
        pixels[target + 1] = Math.round(green / alpha);
        pixels[target + 2] = Math.round(blue / alpha);
      }
      pixels[target + 3] = Math.round(alpha / samples);
    }
  }

  let binary = "";
  for (let start = 0; start < pixels.length; start += 0x8000) {
    binary += String.fromCharCode.apply(null, pixels.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeAndData = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, checksum]);
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceUp = Math.abs(estimate - up);
  const distanceUpLeft = Math.abs(estimate - upLeft);
  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft) {
    return left;
  }
  return distanceUp <= distanceUpLeft ? up : upLeft;
}

/** One row with one of the five PNG filters applied. */
function filterRow(filter, row, previous, bytesPerPixel) {
  const out = Buffer.alloc(row.length);
  for (let i = 0; i < row.length; i += 1) {
    const left = i >= bytesPerPixel ? row[i - bytesPerPixel] : 0;
    const up = previous ? previous[i] : 0;
    const upLeft = previous && i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;
    const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter];
    out[i] = (row[i] - predicted) & 0xff;
  }
  return out;
}

/** How far the filtered bytes are from zero: the usual guess for "compresses well". */
function weight(bytes) {
  let sum = 0;
  for (const byte of bytes) {
    sum += byte < 128 ? byte : 256 - byte;
  }
  return sum;
}

/**
 * The compressed image data. The best filter differs from image to image, so
 * each fixed filter and the row-by-row guess are tried and the smallest wins.
 */
function compressRows(rows, bytesPerPixel) {
  const strategies = [0, 1, 2, 3, 4, "per row"];
  let best;
  for (const strategy of strategies) {
    const parts = [];
    rows.forEach((row, y) => {
      const previous = y > 0 ? rows[y - 1] : undefined;
      let filter = strategy;
      let filtered;
      if (strategy === "per row") {
        let lowest = Infinity;
        for (let candidate = 0; candidate < 5; candidate += 1) {
          const attempt = filterRow(candidate, row, previous, bytesPerPixel);
          const attemptWeight = weight(attempt);
          if (attemptWeight < lowest) {
            lowest = attemptWeight;
            filter = candidate;
            filtered = attempt;
          }
        }
      } else {
        filtered = filterRow(strategy, row, previous, bytesPerPixel);
      }
      parts.push(Buffer.from([filter]), filtered);
    });
    const compressed = zlib.deflateSync(Buffer.concat(parts), { level: 9, memLevel: 9 });
    if (!best || compressed.length < best.length) {
      best = compressed;
    }
  }
  return best;
}

/** An 8-bit PNG in sRGB, without alpha channel when every pixel is opaque. */
function encodePng({ size, rgba, opaque, hash }) {
  const bytesPerPixel = opaque ? 3 : 4;
  const rows = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(size * bytesPerPixel);
    for (let x = 0; x < size; x += 1) {
      rgba.copy(row, x * bytesPerPixel, (y * size + x) * 4, (y * size + x) * 4 + bytesPerPixel);
    }
    rows.push(row);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = opaque ? 2 : 6; // RGB or RGBA
  // compression, filter method and interlace stay 0

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("sRGB", Buffer.from([0])),
    pngChunk("tEXt", Buffer.from(`${SOURCE_HASH_KEYWORD}\0${hash}`, "latin1")),
    pngChunk("IDAT", compressRows(rows, bytesPerPixel)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function alphaAt(rgba, size, x, y) {
  return rgba[(y * size + x) * 4 + 3];
}

async function main() {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    throw new Error(
      "This script needs Playwright with Chromium (npm install --no-save playwright && npx playwright install chromium).",
    );
  }

  const svg = fs.readFileSync(SOURCE_FILE, "utf8");
  if (svg.split(ROUNDED_CORNERS).length !== 2) {
    throw new Error(`icon.svg must contain ${ROUNDED_CORNERS} exactly once: that is the corner radius of the icon`);
  }
  const hash = sourceHash(svg);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const { file, size, fullBleed } of TARGETS) {
      const drawing = fullBleed ? svg.replace(ROUNDED_CORNERS, SQUARE_CORNERS) : svg;
      const rgba = Buffer.from(await page.evaluate(renderInPage, {
        svgBase64: Buffer.from(drawing, "utf8").toString("base64"),
        size,
        oversampling: OVERSAMPLING,
      }), "base64");

      let opaque = true;
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] !== 255) {
          opaque = false;
          break;
        }
      }
      if (fullBleed && !opaque) {
        throw new Error(`${file} has to fill the whole square, but some pixels are transparent`);
      }
      if (!fullBleed && (alphaAt(rgba, size, 0, 0) !== 0 || alphaAt(rgba, size, size >> 1, size >> 1) !== 255)) {
        throw new Error(`${file} should have transparent corners and an opaque middle`);
      }

      const png = encodePng({ size, rgba, opaque, hash });
      fs.writeFileSync(path.join(ICON_DIR, file), png);
      console.log(`${file.padEnd(24)} ${size} x ${size}  ${opaque ? "RGB " : "RGBA"}  ${png.length} bytes`);
    }
  } finally {
    await browser.close();
  }
  console.log(`icon.svg sha256 ${hash}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
