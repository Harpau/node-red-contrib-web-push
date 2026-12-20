"use strict";

const { decodeBase64Url } = require("./base64url");

const PUBLIC_KEY_BYTES = 65;
const PRIVATE_KEY_BYTES = 32;

/**
 * Returns a list of problems with the VAPID settings. The list never repeats
 * the private key, so it is safe for status texts and logs.
 */
function validateVapidDetails({ subject, publicKey, privateKey } = {}) {
  const problems = [];

  if (typeof subject !== "string" || !/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject.trim())) {
    problems.push("subject must be a mailto: address or an https: URL");
  } else if (/^https:\/\/localhost([:/]|$)/i.test(subject.trim())) {
    problems.push("subject must not be an https://localhost URL (Apple rejects it)");
  }

  const publicBytes = decodeBase64Url(publicKey);
  if (!publicBytes || publicBytes.length !== PUBLIC_KEY_BYTES || publicBytes[0] !== 0x04) {
    problems.push("public key must be an uncompressed P-256 key in base64url");
  }

  const privateBytes = decodeBase64Url(privateKey);
  if (!privateBytes || privateBytes.length !== PRIVATE_KEY_BYTES) {
    problems.push("private key must be a 32-byte P-256 key in base64url");
  }

  return problems;
}

module.exports = {
  validateVapidDetails,
};
