"use strict";

const crypto = require("node:crypto");

const MIN_CODE_LENGTH = 8;
const DEFAULT_MAX_NEW_PER_HOUR = 10;
const NEW_WINDOW_MS = 60 * 60 * 1000;
const MAX_WRONG_CODES = 10;
const WRONG_CODE_WINDOW_MS = 10 * 60 * 1000;

/** Counts events in a sliding time window. A limit of 0 means unlimited. */
class RateWindow {
  constructor({ limit, windowMs, now = Date.now }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.events = [];
  }

  prune() {
    const start = this.now() - this.windowMs;
    while (this.events.length > 0 && this.events[0] <= start) {
      this.events.shift();
    }
  }

  /** Milliseconds until the next event is allowed; 0 when it is allowed now. */
  retryAfterMs() {
    if (this.limit <= 0) {
      return 0;
    }
    this.prune();
    return this.events.length < this.limit ? 0 : this.events[0] + this.windowMs - this.now();
  }

  record() {
    if (this.limit > 0) {
      this.prune();
      this.events.push(this.now());
    }
  }
}

/**
 * One RateWindow per key, for a limit that every device has on its own. The
 * windows of keys that have been quiet for the whole time are dropped, so
 * the memory follows the devices that are in use.
 */
class KeyedRateWindow {
  constructor({ limit, windowMs, now = Date.now }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.windows = new Map();
  }

  /** Milliseconds until the next event of this key is allowed; 0 when it is allowed now. */
  retryAfterMs(key) {
    const window = this.windows.get(key);
    return window ? window.retryAfterMs() : 0;
  }

  record(key) {
    let window = this.windows.get(key);
    if (!window) {
      this.forgetQuietKeys();
      window = new RateWindow({ limit: this.limit, windowMs: this.windowMs, now: this.now });
      this.windows.set(key, window);
    }
    window.record();
  }

  forgetQuietKeys() {
    for (const [key, window] of this.windows) {
      window.prune();
      if (window.events.length === 0) {
        this.windows.delete(key);
      }
    }
  }
}

function digest(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/** Compares two codes without revealing how many characters match. */
function codesMatch(provided, expected) {
  return crypto.timingSafeEqual(digest(provided), digest(expected));
}

function refusal(statusCode, reason, message, retryAfterMs) {
  const result = { statusCode, reason, message };
  if (retryAfterMs > 0) {
    result.retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
  }
  return result;
}

/**
 * Decides whether a device that the store does not know yet may register:
 * optional registration code, a pause after too many wrong codes and a limit
 * for new registrations per hour. The state lives in memory and starts fresh
 * with every deploy.
 */
class RegistrationGuard {
  constructor({ code = "", maxNewPerHour = DEFAULT_MAX_NEW_PER_HOUR, now = Date.now } = {}) {
    // Not enumerable, so the code cannot end up in a dump of this object.
    Object.defineProperty(this, "code", { value: code });
    this.newRegistrations = new RateWindow({ limit: maxNewPerHour, windowMs: NEW_WINDOW_MS, now });
    this.wrongCodes = new RateWindow({ limit: MAX_WRONG_CODES, windowMs: WRONG_CODE_WINDOW_MS, now });
  }

  get codeRequired() {
    return this.code !== "";
  }

  /** Milliseconds for which codes are refused after too many wrong ones. */
  codeLockMs() {
    return this.wrongCodes.retryAfterMs();
  }

  /**
   * Returns null when a new registration may go ahead, otherwise an object
   * with `statusCode`, `reason`, `message` and optionally `retryAfterSeconds`.
   * `lockStarted` marks the wrong code that triggered the pause.
   */
  check(providedCode) {
    if (this.codeRequired) {
      const provided = typeof providedCode === "string" ? providedCode.trim() : "";
      if (provided === "") {
        return refusal(403, "code-required", "registration code required");
      }
      // Checked before the comparison: during the pause even the right code
      // is refused, otherwise guessing could simply continue.
      const lockMs = this.codeLockMs();
      if (lockMs > 0) {
        return refusal(429, "code-locked", "too many wrong registration codes, try again later", lockMs);
      }
      if (!codesMatch(provided, this.code)) {
        this.wrongCodes.record();
        const result = refusal(403, "code-invalid", "registration code is not correct");
        result.lockStarted = this.codeLockMs() > 0;
        return result;
      }
    }

    const waitMs = this.newRegistrations.retryAfterMs();
    if (waitMs > 0) {
      return refusal(429, "rate-limited", "too many new subscriptions, try again later", waitMs);
    }
    return null;
  }

  recordRegistration() {
    this.newRegistrations.record();
  }
}

module.exports = {
  DEFAULT_MAX_NEW_PER_HOUR,
  MAX_WRONG_CODES,
  MIN_CODE_LENGTH,
  WRONG_CODE_WINDOW_MS,
  KeyedRateWindow,
  RateWindow,
  RegistrationGuard,
  codesMatch,
};
