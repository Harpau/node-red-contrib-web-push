// QR code of a short text, such as the address of the subscription page, for
// the dialog of the subscribe node. Byte mode, error correction level M,
// versions 1 to 40 (ISO/IEC 18004). The editor loads this file from the
// "resources" folder of the package and the tests load it with require(), so
// it uses neither browser objects nor Node.js modules.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.WebPushQr = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MAX_VERSION = 40;
  // Level M, by version: the codewords of error correction in each block and
  // the number of blocks (Table 9 of the standard).
  const ECC_PER_BLOCK = [
    10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
    26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
  ];
  const BLOCKS = [
    1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
    17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
  ];
  const LEVEL_M = 0;
  const FORMAT_GENERATOR = 0x537;
  const FORMAT_MASK = 0x5412;
  const VERSION_GENERATOR = 0x1f25;

  // The eight patterns that turn data modules over, so that the symbol has no
  // large areas of one colour and nothing that looks like a finder pattern.
  const MASKS = [
    (row, col) => (row + col) % 2 === 0,
    (row) => row % 2 === 0,
    (row, col) => col % 3 === 0,
    (row, col) => (row + col) % 3 === 0,
    (row, col) => (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0,
    (row, col) => ((row * col) % 2) + ((row * col) % 3) === 0,
    (row, col) => (((row * col) % 2) + ((row * col) % 3)) % 2 === 0,
    (row, col) => (((row + col) % 2) + ((row * col) % 3)) % 2 === 0,
  ];

  // Powers and logarithms of 2 in GF(256), the field of the Reed-Solomon code.
  const EXP = new Array(510);
  const LOG = new Array(256);
  for (let power = 0, value = 1; power < 255; power += 1) {
    EXP[power] = value;
    EXP[power + 255] = value;
    LOG[value] = power;
    value <<= 1;
    if (value & 0x100) {
      value ^= 0x11d;
    }
  }

  function multiply(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  /** (x + 2^0)(x + 2^1)...(x + 2^(degree-1)), coefficients from the highest power down. */
  function generatorPolynomial(degree) {
    let polynomial = [1];
    for (let power = 0; power < degree; power += 1) {
      const next = new Array(polynomial.length + 1).fill(0);
      for (let i = 0; i < polynomial.length; i += 1) {
        next[i] ^= polynomial[i];
        next[i + 1] ^= multiply(polynomial[i], EXP[power]);
      }
      polynomial = next;
    }
    return polynomial;
  }

  /** The codewords of error correction for one block: what the division by the generator leaves. */
  function errorCorrection(data, generator) {
    const length = generator.length - 1;
    const work = data.concat(new Array(length).fill(0));
    for (let i = 0; i < data.length; i += 1) {
      const factor = work[i];
      if (factor !== 0) {
        for (let j = 1; j <= length; j += 1) {
          work[i + j] ^= multiply(generator[j], factor);
        }
      }
    }
    return work.slice(data.length);
  }

  function utf8Bytes(text) {
    const bytes = [];
    for (const symbol of String(text)) {
      let code = symbol.codePointAt(0);
      if (code >= 0xd800 && code <= 0xdfff) {
        code = 0xfffd; // half of a pair has no encoding of its own
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      } else {
        bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      }
    }
    return bytes;
  }

  /** Centers of the alignment patterns of a version, for rows and columns alike. */
  function alignmentCenters(version) {
    if (version === 1) {
      return [];
    }
    const count = Math.floor(version / 7) + 2;
    const last = 4 * version + 10;
    // Evenly spaced from the last one back, with an even step. Version 32 is
    // the one place where the table of the standard does not round up.
    const step = version === 32 ? 26 : 2 * Math.ceil((last - 6) / (2 * (count - 1)));
    const centers = [6];
    for (let i = count - 2; i >= 0; i -= 1) {
      centers.push(last - i * step);
    }
    return centers;
  }

  /** All codewords of a version, data and error correction together. */
  function totalCodewords(version) {
    // Modules that are left for codewords: all of them, without the finder
    // patterns with their separators, the timing patterns and the format
    // information ...
    let modules = (16 * version + 128) * version + 64;
    if (version >= 2) {
      // ... without the alignment patterns ...
      const count = Math.floor(version / 7) + 2;
      modules -= (25 * count - 10) * count - 55;
    }
    if (version >= 7) {
      // ... and without the version information.
      modules -= 36;
    }
    return Math.floor(modules / 8);
  }

  function dataCodewords(version) {
    return totalCodewords(version) - ECC_PER_BLOCK[version - 1] * BLOCKS[version - 1];
  }

  /** Bits of the field that says how many bytes follow. */
  function countBits(version) {
    return version < 10 ? 8 : 16;
  }

  /** The smallest version that holds this many bytes, or 0 when none does. */
  function smallestVersion(byteCount) {
    for (let version = 1; version <= MAX_VERSION; version += 1) {
      if (4 + countBits(version) + 8 * byteCount <= 8 * dataCodewords(version)) {
        return version;
      }
    }
    return 0;
  }

  /** The data codewords: mode, length, the bytes, and padding up to the capacity of the version. */
  function dataStream(bytes, version) {
    const capacity = dataCodewords(version);
    const bits = [];
    const put = (value, length) => {
      for (let i = length - 1; i >= 0; i -= 1) {
        bits.push((value >>> i) & 1);
      }
    };
    put(4, 4); // byte mode
    put(bytes.length, countBits(version));
    for (const byte of bytes) {
      put(byte, 8);
    }
    // In byte mode the data ends four bits before a codeword does, in every
    // version: the terminator of four light bits always fits and fills it.
    put(0, 4);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let codeword = 0;
      for (let j = 0; j < 8; j += 1) {
        codeword = (codeword << 1) | bits[i + j];
      }
      codewords.push(codeword);
    }
    for (let pad = 0xec; codewords.length < capacity; pad = pad === 0xec ? 0x11 : 0xec) {
      codewords.push(pad);
    }
    return codewords;
  }

  /**
   * Splits the data into the blocks of the version, adds the error correction
   * of each block and returns the codewords in the order they are placed in:
   * first the data of all blocks in turn, then their error correction.
   */
  function interleave(data, version) {
    const blocks = BLOCKS[version - 1];
    const eccLength = ECC_PER_BLOCK[version - 1];
    const total = totalCodewords(version);
    const shortLength = Math.floor(total / blocks) - eccLength;
    // The last blocks hold one data codeword more than the others.
    const longBlocks = total % blocks;
    const generator = generatorPolynomial(eccLength);

    const dataBlocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let i = 0; i < blocks; i += 1) {
      const length = shortLength + (i >= blocks - longBlocks ? 1 : 0);
      const block = data.slice(offset, offset + length);
      offset += length;
      dataBlocks.push(block);
      eccBlocks.push(errorCorrection(block, generator));
    }

    const codewords = [];
    for (let i = 0; i <= shortLength; i += 1) {
      for (const block of dataBlocks) {
        if (i < block.length) {
          codewords.push(block[i]);
        }
      }
    }
    for (let i = 0; i < eccLength; i += 1) {
      for (const block of eccBlocks) {
        codewords.push(block[i]);
      }
    }
    return codewords;
  }

  /** `value` followed by the remainder of its division by `generator`, as the BCH codes of the standard are built. */
  function withCheckBits(value, generator, checkBits) {
    let remainder = value;
    for (let i = 0; i < checkBits; i += 1) {
      remainder = (remainder << 1) ^ ((remainder >>> (checkBits - 1)) * generator);
    }
    return (value << checkBits) | remainder;
  }

  /**
   * The modules that are the same for every symbol of a version: finder,
   * timing and alignment patterns and the version information. `reserved`
   * marks them and the places of the format information, where no data goes.
   */
  function functionPatterns(version) {
    const size = 4 * version + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(false));
    const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (row, col, dark) => {
      modules[row][col] = dark;
      reserved[row][col] = true;
    };

    // Timing patterns: every other module of row 6 and column 6.
    for (let i = 0; i < size; i += 1) {
      set(6, i, i % 2 === 0);
      set(i, 6, i % 2 === 0);
    }

    // Finder patterns in three corners, each with a light separator around it.
    for (const [centerRow, centerCol] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
      for (let dy = -4; dy <= 4; dy += 1) {
        for (let dx = -4; dx <= 4; dx += 1) {
          const row = centerRow + dy;
          const col = centerCol + dx;
          if (row >= 0 && row < size && col >= 0 && col < size) {
            const distance = Math.max(Math.abs(dx), Math.abs(dy));
            set(row, col, distance !== 2 && distance !== 4);
          }
        }
      }
    }

    // Alignment patterns, except where a finder pattern is.
    const centers = alignmentCenters(version);
    const last = centers.length - 1;
    centers.forEach((centerRow, i) => {
      centers.forEach((centerCol, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) {
          return;
        }
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            set(centerRow + dy, centerCol + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      });
    });

    // The places of the format information; its bits depend on the mask and
    // are drawn later. One module next to them is always dark.
    for (let i = 0; i <= 8; i += 1) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
    for (let i = 0; i < 8; i += 1) {
      reserved[8][size - 1 - i] = true;
      reserved[size - 1 - i][8] = true;
    }
    set(size - 8, 8, true);

    // From version 7 on the symbol names its version, twice.
    if (version >= 7) {
      const bits = withCheckBits(version, VERSION_GENERATOR, 12);
      for (let i = 0; i < 18; i += 1) {
        const dark = ((bits >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        set(a, b, dark);
        set(b, a, dark);
      }
    }
    return { modules, reserved };
  }

  /** Writes the codewords into the free modules, in the zigzag of column pairs from the bottom right. */
  function placeData(modules, reserved, codewords) {
    const size = modules.length;
    let bit = 0;
    let upward = true;
    for (let right = size - 1; right > 0; right -= 2) {
      if (right === 6) {
        right -= 1; // the column of the timing pattern is no part of a pair
      }
      for (let step = 0; step < size; step += 1) {
        const row = upward ? size - 1 - step : step;
        for (const col of [right, right - 1]) {
          if (!reserved[row][col]) {
            // The few modules that are left over stay light.
            if (bit < codewords.length * 8) {
              modules[row][col] = ((codewords[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1;
            }
            bit += 1;
          }
        }
      }
      upward = !upward;
    }
  }

  /** Draws the format information: the level of error correction and the mask, twice. */
  function drawFormat(modules, mask) {
    const size = modules.length;
    const bits = withCheckBits((LEVEL_M << 3) | mask, FORMAT_GENERATOR, 10) ^ FORMAT_MASK;
    for (let i = 0; i < 15; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      // Around the finder pattern at the top left ...
      if (i < 6) {
        modules[i][8] = dark;
      } else if (i === 6) {
        modules[7][8] = dark;
      } else if (i === 7) {
        modules[8][8] = dark;
      } else if (i === 8) {
        modules[8][7] = dark;
      } else {
        modules[8][14 - i] = dark;
      }
      // ... and split between the other two.
      if (i < 8) {
        modules[8][size - 1 - i] = dark;
      } else {
        modules[size - 15 + i][8] = dark;
      }
    }
  }

  const FINDER_LIKE = [true, false, true, true, true, false, true, false, false, false, false];

  function hasPatternAt(line, start, reversed) {
    for (let i = 0; i < FINDER_LIKE.length; i += 1) {
      if (line[start + i] !== FINDER_LIKE[reversed ? FINDER_LIKE.length - 1 - i : i]) {
        return false;
      }
    }
    return true;
  }

  /** How hard a symbol is to read, by the four rules of the standard. The mask with the lowest score is used. */
  function penalty(modules) {
    const size = modules.length;
    let score = 0;
    let dark = 0;

    for (let a = 0; a < size; a += 1) {
      const column = modules.map((row) => row[a]);
      for (const line of [modules[a], column]) {
        // Five or more modules of one colour in a row.
        let run = 1;
        for (let b = 1; b <= size; b += 1) {
          if (b < size && line[b] === line[b - 1]) {
            run += 1;
          } else {
            if (run >= 5) {
              score += run - 2;
            }
            run = 1;
          }
        }
        // What a reader could take for a finder pattern.
        for (let b = 0; b + FINDER_LIKE.length <= size; b += 1) {
          if (hasPatternAt(line, b, false) || hasPatternAt(line, b, true)) {
            score += 40;
          }
        }
      }
      for (let b = 0; b < size; b += 1) {
        if (modules[a][b]) {
          dark += 1;
        }
        // Squares of four modules of one colour.
        if (a > 0 && b > 0) {
          const colour = modules[a][b];
          if (modules[a - 1][b] === colour && modules[a][b - 1] === colour && modules[a - 1][b - 1] === colour) {
            score += 3;
          }
        }
      }
    }

    // How far the share of dark modules is from one half, in steps of 5 %.
    score += 10 * Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5);
    return score;
  }

  /**
   * The QR code of `text` as `{ version, mask, size, modules }`, where
   * `modules[row][column]` is true for a dark module. The quiet zone of four
   * light modules around the symbol is up to whoever draws it. Returns null
   * for a text that is too long for a QR code of level M (2331 bytes).
   */
  function encode(text) {
    const bytes = utf8Bytes(text);
    const version = smallestVersion(bytes.length);
    if (version === 0) {
      return null;
    }
    const codewords = interleave(dataStream(bytes, version), version);
    const { modules: base, reserved } = functionPatterns(version);
    placeData(base, reserved, codewords);

    let best = null;
    for (let mask = 0; mask < MASKS.length; mask += 1) {
      const modules = base.map((row, r) => row.map((dark, c) => (reserved[r][c] ? dark : dark !== MASKS[mask](r, c))));
      drawFormat(modules, mask);
      const score = penalty(modules);
      if (best === null || score < best.score) {
        best = { score, mask, modules };
      }
    }
    return { version, mask: best.mask, size: base.length, modules: best.modules };
  }

  return { encode };
});
