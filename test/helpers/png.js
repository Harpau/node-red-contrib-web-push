"use strict";

const zlib = require("node:zlib");

// Reads the kind of PNG file this package ships: 8 bits per channel, RGB or
// RGBA, not interlaced. It shares no code with scripts/render-icons.js, so
// the tests do not check the files with the code that wrote them.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readChunks(buffer) {
  if (!buffer.subarray(0, SIGNATURE.length).equals(SIGNATURE)) {
    throw new Error("not a PNG file");
  }
  const chunks = [];
  let offset = SIGNATURE.length;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const end = offset + 8 + length;
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    if (end + 4 > buffer.length || crc32(buffer.subarray(offset + 4, end)) !== buffer.readUInt32BE(end)) {
      throw new Error(`PNG chunk ${type} is damaged`);
    }
    chunks.push({ type, data: buffer.subarray(offset + 8, end) });
    offset = end + 4;
  }
  return chunks;
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) {
    return left;
  }
  return toUp <= toUpLeft ? up : upLeft;
}

/**
 * `channels` is 3 for RGB and 4 for RGBA, `text` holds the tEXt entries, and
 * `pixel(x, y)` returns [red, green, blue, alpha] with alpha 255 for RGB.
 */
function readPng(buffer) {
  const chunks = readChunks(buffer);
  const types = chunks.map((chunk) => chunk.type);
  if (types[0] !== "IHDR" || types.at(-1) !== "IEND") {
    throw new Error("a PNG file starts with IHDR and ends with IEND");
  }

  const header = chunks[0].data;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [bitDepth, colorType, , , interlace] = header.subarray(8);
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
    throw new Error(`unexpected PNG format: ${bitDepth} bits, color type ${colorType}, interlace ${interlace}`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;

  const filtered = zlib.inflateSync(Buffer.concat(chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data)));
  if (filtered.length !== height * (stride + 1)) {
    throw new Error("the PNG image data does not match the image size");
  }
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = filtered[y * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? pixels[y * stride + i - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= channels ? pixels[(y - 1) * stride + i - channels] : 0;
      const predictions = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)];
      if (filter >= predictions.length) {
        throw new Error(`unknown PNG filter ${filter}`);
      }
      pixels[y * stride + i] = (filtered[y * (stride + 1) + 1 + i] + predictions[filter]) & 0xff;
    }
  }

  const text = {};
  for (const { data } of chunks.filter((chunk) => chunk.type === "tEXt")) {
    const separator = data.indexOf(0);
    text[data.toString("latin1", 0, separator)] = data.toString("latin1", separator + 1);
  }

  return {
    width,
    height,
    channels,
    types,
    text,
    pixel(x, y) {
      const start = y * stride + x * channels;
      return [pixels[start], pixels[start + 1], pixels[start + 2], channels === 4 ? pixels[start + 3] : 255];
    },
  };
}

module.exports = { readPng };
