"use strict";

const crypto = require("node:crypto");

const { decodeBase64Url } = require("./base64url");

const PUBLIC_KEY_BYTES = 65;
const PRIVATE_KEY_BYTES = 32;

/**
 * Brings a pasted key into the form the push library accepts: without
 * surrounding white space and without the "=" padding of plain base64.
 */
function normalizeVapidKey(value) {
  return typeof value === "string" ? value.trim().replace(/=+$/, "") : "";
}

/** The public key that belongs to a private key, or null for an unusable one. */
function derivePublicKey(privateBytes) {
  try {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(privateBytes);
    return ecdh.getPublicKey();
  } catch {
    return null;
  }
}

function isUrl(text) {
  try {
    return Boolean(new URL(text));
  } catch {
    return false;
  }
}

/**
 * Returns a list of problems with the VAPID settings. The list never repeats
 * the private key, so it is safe for status texts and logs.
 */
function validateVapidDetails({ subject, publicKey, privateKey } = {}) {
  const problems = [];

  const subjectText = typeof subject === "string" ? subject.trim() : "";
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subjectText) || !isUrl(subjectText)) {
    problems.push("subject must be a mailto: address or an https: URL");
  } else if (/^https:\/\/localhost([:/]|$)/i.test(subjectText)) {
    problems.push("subject must not be an https://localhost URL (Apple rejects it)");
  }

  const publicBytes = decodeBase64Url(publicKey);
  const publicKeyFits = Boolean(publicBytes) && publicBytes.length === PUBLIC_KEY_BYTES && publicBytes[0] === 0x04;
  if (!publicKeyFits) {
    problems.push("public key must be an uncompressed P-256 key in base64url");
  }

  const privateBytes = decodeBase64Url(privateKey);
  const privateKeyFits = Boolean(privateBytes) && privateBytes.length === PRIVATE_KEY_BYTES;
  if (!privateKeyFits) {
    problems.push("private key must be a 32-byte P-256 key in base64url");
  }

  // Keys from two different pairs look fine one by one, but every push
  // service rejects what they sign. The private key determines the public
  // key, so the pair can be checked here.
  if (publicKeyFits && privateKeyFits) {
    const derived = derivePublicKey(privateBytes);
    if (!derived) {
      problems.push("private key is not a valid P-256 key");
    } else if (!derived.equals(publicBytes)) {
      problems.push("public key and private key do not belong together");
    }
  }

  return problems;
}

module.exports = {
  normalizeVapidKey,
  validateVapidDetails,
};
