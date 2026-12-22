"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * Writes a file in the Node-RED user directory that only its owner may read.
 * The text goes into a temporary file first, which then takes the place of
 * the old one: whoever reads the file gets the old text or the new one, also
 * after a power failure, and never a part of one.
 */
async function writePrivateFile(filePath, text) {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tempPath, text, { mode: 0o600 });
  await fs.rename(tempPath, filePath);
}

module.exports = {
  writePrivateFile,
};
