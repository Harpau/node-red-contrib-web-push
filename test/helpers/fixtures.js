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
  // Node drops leading zero bytes of the private key; VAPID wants 32 bytes.
  const privateBytes = ecdh.getPrivateKey();
  const padded = Buffer.concat([Buffer.alloc(32 - privateBytes.length), privateBytes]);
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: padded.toString("base64url"),
  };
}

module.exports = {
  createClientKeys,
  createSubscription,
  createVapidKeys,
};
