"use strict";

const crypto = require("node:crypto");

function createClientKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ecdh,
    auth,
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    },
  };
}

function createSubscription(host = "fcm.googleapis.com", id = crypto.randomUUID()) {
  return {
    endpoint: `https://${host}/fcm/send/${id}`,
    keys: createClientKeys().keys,
  };
}

function createVapidKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: ecdh.getPrivateKey().toString("base64url").padStart(43, "A"),
  };
}

module.exports = {
  createClientKeys,
  createSubscription,
  createVapidKeys,
};
