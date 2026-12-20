"use strict";

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

function decodeBase64Url(value) {
  if (typeof value !== "string" || value.length === 0 || !BASE64URL_PATTERN.test(value)) {
    return null;
  }
  return Buffer.from(value.replace(/=+$/, ""), "base64url");
}

module.exports = {
  decodeBase64Url,
};
