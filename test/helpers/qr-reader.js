"use strict";

const assert = require("node:assert/strict");

// A reader for QR codes as resources/qr.js makes them: it takes the modules
// of a symbol and returns the text, and it fails on anything that a symbol of
// ISO/IEC 18004 must not have. It shares no code and no table with the
// encoder, so that a mistake in one of them does not go unnoticed in both.

// Annex E: centers of the alignment patterns, by version.
const ALIGNMENT_CENTERS = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

// Table 9, error correction level M, by version: the codewords of error
// correction in each block, then the groups of blocks as [number of blocks,
// data codewords in each].
const BLOCKS_M = [
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
  [26, [4, 43], [1, 44]],
  [30, [1, 50], [4, 51]],
  [22, [6, 36], [2, 37]],
  [22, [8, 37], [1, 38]],
  [24, [4, 40], [5, 41]],
  [24, [5, 41], [5, 42]],
  [28, [7, 45], [3, 46]],
  [28, [10, 46], [1, 47]],
  [26, [9, 43], [4, 44]],
  [26, [3, 44], [11, 45]],
  [26, [3, 41], [13, 42]],
  [26, [17, 42]],
  [28, [17, 46]],
  [28, [4, 47], [14, 48]],
  [28, [6, 45], [14, 46]],
  [28, [8, 47], [13, 48]],
  [28, [19, 46], [4, 47]],
  [28, [22, 45], [3, 46]],
  [28, [3, 45], [23, 46]],
  [28, [21, 45], [7, 46]],
  [28, [19, 47], [10, 48]],
  [28, [2, 46], [29, 47]],
  [28, [10, 46], [23, 47]],
  [28, [14, 46], [21, 47]],
  [28, [14, 46], [23, 47]],
  [28, [12, 47], [26, 48]],
  [28, [6, 47], [34, 48]],
  [28, [29, 46], [14, 47]],
  [28, [13, 46], [32, 47]],
  [28, [40, 47], [7, 48]],
  [28, [18, 47], [31, 48]],
];

// The eight masks of Table 10, with i for the row and j for the column.
const MASK_CONDITIONS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.trunc(i / 2) + Math.trunc(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

const FORMAT_GENERATOR = 0b10100110111;
const FORMAT_MASK = 0b101010000010010;
const VERSION_GENERATOR = 0b1111100100101;

/** How many bytes a symbol of this version holds at level M. */
function capacityBytes(version) {
  if (version < 1) {
    return 0;
  }
  const [, ...groups] = BLOCKS_M[version - 1];
  const dataCodewords = groups.reduce((sum, [count, length]) => sum + count * length, 0);
  // Without the mode (4 bits) and the number of bytes (8 or 16 bits).
  return Math.floor((dataCodewords * 8 - 4 - (version <= 9 ? 8 : 16)) / 8);
}

function bitLength(value) {
  return value === 0 ? 0 : Math.floor(Math.log2(value)) + 1;
}

/** What is left when `value` is divided by `generator`, both as polynomials over GF(2). */
function remainderOf(value, generator) {
  const width = bitLength(generator);
  for (let bit = bitLength(value) - 1; bit >= width - 1; bit -= 1) {
    if ((value >>> bit) & 1) {
      value ^= generator << (bit - width + 1);
    }
  }
  return value;
}

/** Product in GF(256) with the polynomial x^8 + x^4 + x^3 + x^2 + 1, by shifting and adding. */
function gfMultiply(a, b) {
  let product = 0;
  for (; b > 0; b >>>= 1) {
    if (b & 1) {
      product ^= a;
    }
    a <<= 1;
    if (a & 0x100) {
      a ^= 0b100011101;
    }
  }
  return product;
}

function numberFromBits(modules, places) {
  // places[0] is the least significant bit.
  return places.reduce((value, [row, col], index) => value | ((modules[row][col] ? 1 : 0) << index), 0);
}

function readFormat(modules) {
  const size = modules.length;
  const first = [];
  for (const row of [0, 1, 2, 3, 4, 5, 7, 8]) {
    first.push([row, 8]);
  }
  for (const col of [7, 5, 4, 3, 2, 1, 0]) {
    first.push([8, col]);
  }
  const second = [];
  for (let i = 0; i < 8; i += 1) {
    second.push([8, size - 1 - i]);
  }
  for (let i = 0; i < 7; i += 1) {
    second.push([size - 7 + i, 8]);
  }
  const values = [first, second].map((places) => numberFromBits(modules, places) ^ FORMAT_MASK);
  assert.equal(values[0], values[1], "the two copies of the format information differ");
  assert.equal(remainderOf(values[0], FORMAT_GENERATOR), 0, "the format information has wrong check bits");
  return { level: values[0] >>> 13, mask: (values[0] >>> 10) & 7 };
}

function readVersion(modules) {
  const size = modules.length;
  const topRight = [];
  const bottomLeft = [];
  for (let i = 0; i < 18; i += 1) {
    topRight.push([Math.floor(i / 3), size - 11 + (i % 3)]);
    bottomLeft.push([size - 11 + (i % 3), Math.floor(i / 3)]);
  }
  const values = [topRight, bottomLeft].map((places) => numberFromBits(modules, places));
  assert.equal(values[0], values[1], "the two copies of the version information differ");
  assert.equal(remainderOf(values[0], VERSION_GENERATOR), 0, "the version information has wrong check bits");
  return values[0] >>> 12;
}

/** The alignment patterns of a version as centers [row, column], without those a finder pattern covers. */
function alignmentPatterns(version) {
  const centers = ALIGNMENT_CENTERS[version - 1];
  const first = centers[0];
  const last = centers[centers.length - 1];
  const patterns = [];
  for (const row of centers) {
    for (const col of centers) {
      const inFinder = (row === first && col === first) || (row === first && col === last) || (row === last && col === first);
      if (!inFinder) {
        patterns.push([row, col]);
      }
    }
  }
  return patterns;
}

function checkFixedPatterns(modules, version) {
  const size = modules.length;
  const expectDark = (row, col, dark, what) => {
    assert.equal(modules[row][col], dark, `${what}: module ${row},${col} should be ${dark ? "dark" : "light"}`);
  };

  // Finder patterns: a dark square of 3 in a light ring in a dark ring, and a
  // light separator towards the rest of the symbol.
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let row = top - 1; row <= top + 7; row += 1) {
      for (let col = left - 1; col <= left + 7; col += 1) {
        if (row < 0 || col < 0 || row >= size || col >= size) {
          continue;
        }
        const y = row - top;
        const x = col - left;
        const inside = y >= 0 && y <= 6 && x >= 0 && x <= 6;
        const ring = y === 0 || y === 6 || x === 0 || x === 6;
        const core = y >= 2 && y <= 4 && x >= 2 && x <= 4;
        expectDark(row, col, inside && (ring || core), "finder pattern");
      }
    }
  }

  // Timing patterns between the finder patterns.
  for (let i = 8; i <= size - 9; i += 1) {
    expectDark(6, i, i % 2 === 0, "timing pattern");
    expectDark(i, 6, i % 2 === 0, "timing pattern");
  }

  // Alignment patterns: a dark module in a light ring in a dark ring.
  for (const [centerRow, centerCol] of alignmentPatterns(version)) {
    for (let y = -2; y <= 2; y += 1) {
      for (let x = -2; x <= 2; x += 1) {
        const ring = Math.abs(y) === 2 || Math.abs(x) === 2;
        expectDark(centerRow + y, centerCol + x, ring || (y === 0 && x === 0), "alignment pattern");
      }
    }
  }

  expectDark(size - 8, 8, true, "dark module");
}

/** Whether a module belongs to a fixed pattern or to format or version information, so that it holds no data. */
function functionMap(version) {
  const size = 4 * version + 17;
  const map = Array.from({ length: size }, () => new Array(size).fill(false));
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const nearTop = row <= 8;
      const nearLeft = col <= 8;
      const nearBottom = row >= size - 8;
      const nearRight = col >= size - 8;
      if ((nearTop && nearLeft) || (nearTop && nearRight) || (nearBottom && nearLeft) || row === 6 || col === 6) {
        map[row][col] = true;
      }
      if (version >= 7) {
        const farRows = row >= size - 11 && row <= size - 9;
        const farCols = col >= size - 11 && col <= size - 9;
        if ((row <= 5 && farCols) || (col <= 5 && farRows)) {
          map[row][col] = true;
        }
      }
    }
  }
  for (const [centerRow, centerCol] of alignmentPatterns(version)) {
    for (let y = -2; y <= 2; y += 1) {
      for (let x = -2; x <= 2; x += 1) {
        map[centerRow + y][centerCol + x] = true;
      }
    }
  }
  return map;
}

/** The bits of the data area in the order they were placed in, with the mask taken off. */
function readDataBits(modules, version, mask) {
  const size = modules.length;
  const isFunction = functionMap(version);
  const turnedOver = MASK_CONDITIONS[mask];
  const bits = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let n = 0; n < size; n += 1) {
      const row = upward ? size - 1 - n : n;
      for (const col of [right, right - 1]) {
        if (!isFunction[row][col]) {
          bits.push(modules[row][col] !== turnedOver(row, col) ? 1 : 0);
        }
      }
    }
    upward = !upward;
  }
  return bits;
}

/**
 * Reads a symbol. `modules[row][column]` is true for a dark module.
 * Returns `{ version, mask, bytes, text }`.
 */
function readQr(modules) {
  const size = modules.length;
  assert.ok(Number.isInteger((size - 17) / 4), `a symbol cannot have ${size} modules on a side`);
  const version = (size - 17) / 4;
  assert.ok(version >= 1 && version <= 40, `there is no version ${version}`);
  for (const row of modules) {
    assert.equal(row.length, size, "the symbol is not square");
    for (const module of row) {
      assert.equal(typeof module, "boolean");
    }
  }

  checkFixedPatterns(modules, version);
  const { level, mask } = readFormat(modules);
  assert.equal(level, 0b00, "the level of error correction is not M");
  if (version >= 7) {
    assert.equal(readVersion(modules), version, "the version information names another version");
  }

  // Codewords, eight bits each, and a few bits that are left over.
  const [eccLength, ...groups] = BLOCKS_M[version - 1];
  const dataLengths = groups.flatMap(([count, length]) => new Array(count).fill(length));
  const totalCodewords = dataLengths.reduce((sum, length) => sum + length + eccLength, 0);
  const bits = readDataBits(modules, version, mask);
  const leftOver = bits.length - totalCodewords * 8;
  assert.ok(leftOver >= 0 && leftOver <= 7, `${bits.length} data modules do not fit ${totalCodewords} codewords`);
  assert.ok(bits.slice(totalCodewords * 8).every((bit) => bit === 0), "the bits after the last codeword are not zero");
  const codewords = [];
  for (let i = 0; i < totalCodewords; i += 1) {
    codewords.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2));
  }

  // Back into blocks: the data of all blocks was written in turn, then their
  // error correction.
  const blocks = dataLengths.map(() => ({ data: [], ecc: [] }));
  let next = 0;
  for (let i = 0; i < Math.max(...dataLengths); i += 1) {
    blocks.forEach((block, index) => {
      if (i < dataLengths[index]) {
        block.data.push(codewords[next]);
        next += 1;
      }
    });
  }
  for (let i = 0; i < eccLength; i += 1) {
    for (const block of blocks) {
      block.ecc.push(codewords[next]);
      next += 1;
    }
  }
  assert.equal(next, totalCodewords);

  // Reed-Solomon: a block without errors is zero at the first powers of 2.
  blocks.forEach((block, index) => {
    const received = block.data.concat(block.ecc);
    for (let power = 0, point = 1; power < eccLength; power += 1, point = gfMultiply(point, 2)) {
      const syndrome = received.reduce((sum, codeword) => gfMultiply(sum, point) ^ codeword, 0);
      assert.equal(syndrome, 0, `block ${index + 1} of version ${version} has wrong error correction`);
    }
  });

  // The data: mode, number of bytes, the bytes, and padding to the end.
  const stream = blocks.flatMap((block) => block.data).flatMap((codeword) => codeword.toString(2).padStart(8, "0").split("").map(Number));
  let position = 0;
  const take = (length) => {
    assert.ok(position + length <= stream.length, "the data ends too early");
    const value = parseInt(stream.slice(position, position + length).join(""), 2);
    position += length;
    return value;
  };
  assert.equal(take(4), 0b0100, "the data is not in byte mode");
  const count = take(version <= 9 ? 8 : 16);
  const bytes = [];
  for (let i = 0; i < count; i += 1) {
    bytes.push(take(8));
  }
  const terminator = Math.min(4, stream.length - position);
  assert.equal(terminator > 0 ? take(terminator) : 0, 0, "the terminator is not zero");
  const toBoundary = (8 - (position % 8)) % 8;
  assert.equal(toBoundary > 0 ? take(toBoundary) : 0, 0, "the bits up to the next codeword are not zero");
  for (let pad = 0b11101100; position < stream.length; pad = pad === 0b11101100 ? 0b00010001 : 0b11101100) {
    assert.equal(take(8), pad, "the padding is not the pattern of the standard");
  }

  return { version, mask, bytes, text: Buffer.from(bytes).toString("utf8") };
}

module.exports = { ALIGNMENT_CENTERS, BLOCKS_M, capacityBytes, readQr };
