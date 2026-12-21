"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const util = require("node:util");

const {
  DEFAULT_MAX_NEW_PER_HOUR,
  MAX_WRONG_CODES,
  MIN_CODE_LENGTH,
  WRONG_CODE_WINDOW_MS,
  KeyedRateWindow,
  RateWindow,
  RegistrationGuard,
  codesMatch,
} = require("../lib/registration-guard");

const CODE = "k7q2-m9xf-3rtp";

function clock(start = 1_000_000) {
  let time = start;
  const now = () => time;
  now.advance = (ms) => { time += ms; };
  return now;
}

test("a rate window frees a slot when its oldest event leaves the window", () => {
  const now = clock();
  const window = new RateWindow({ limit: 2, windowMs: 1000, now });
  assert.equal(window.retryAfterMs(), 0);
  window.record();
  now.advance(400);
  window.record();
  assert.equal(window.retryAfterMs(), 600);
  now.advance(599);
  assert.equal(window.retryAfterMs(), 1);
  now.advance(1);
  assert.equal(window.retryAfterMs(), 0);
  window.record();
  assert.equal(window.retryAfterMs(), 400);
});

test("a rate window with limit 0 never blocks and keeps no events", () => {
  const window = new RateWindow({ limit: 0, windowMs: 1000, now: clock() });
  for (let count = 0; count < 100; count += 1) {
    window.record();
  }
  assert.equal(window.retryAfterMs(), 0);
  assert.equal(window.events.length, 0);
});

test("a keyed rate window counts for every key on its own", () => {
  const now = clock();
  const windows = new KeyedRateWindow({ limit: 2, windowMs: 1000, now });
  // A key that never did anything may go ahead, and asking keeps nothing.
  assert.equal(windows.retryAfterMs("tablet"), 0);
  assert.equal(windows.windows.size, 0);
  windows.record("tablet");
  now.advance(400);
  windows.record("tablet");
  assert.equal(windows.retryAfterMs("tablet"), 600);
  // What one device did does not hold another one back.
  assert.equal(windows.retryAfterMs("phone"), 0);
  windows.record("phone");
  assert.equal(windows.retryAfterMs("phone"), 0);
  now.advance(600);
  assert.equal(windows.retryAfterMs("tablet"), 0);
  windows.record("tablet");
  assert.equal(windows.retryAfterMs("tablet"), 400);
  // Names that objects have by themselves are keys like any other.
  for (const key of ["constructor", "__proto__", "toString"]) {
    assert.equal(windows.retryAfterMs(key), 0, key);
    windows.record(key);
    windows.record(key);
    assert.equal(windows.retryAfterMs(key), 1000, key);
  }
});

test("a keyed rate window forgets keys that have been quiet for the whole time", () => {
  const now = clock();
  const windows = new KeyedRateWindow({ limit: 5, windowMs: 1000, now });
  for (let device = 0; device < 50; device += 1) {
    windows.record(`device-${device}`);
  }
  assert.equal(windows.windows.size, 50);
  now.advance(500);
  windows.record("device-0");
  now.advance(500);
  // The next new key makes room: only the device that was active since stays.
  windows.record("late");
  assert.deepEqual([...windows.windows.keys()], ["device-0", "late"]);
  assert.equal(windows.windows.get("device-0").events.length, 1);
  // A key that was dropped starts again with an empty window.
  assert.equal(windows.retryAfterMs("device-7"), 0);
});

test("a keyed rate window with limit 0 never blocks", () => {
  const windows = new KeyedRateWindow({ limit: 0, windowMs: 1000, now: clock() });
  for (let count = 0; count < 100; count += 1) {
    windows.record("tablet");
  }
  assert.equal(windows.retryAfterMs("tablet"), 0);
});

test("codes are compared as a whole", () => {
  assert.equal(codesMatch(CODE, CODE), true);
  assert.equal(codesMatch("k7q2-m9xf-3rtq", CODE), false);
  assert.equal(codesMatch(CODE.slice(0, -1), CODE), false);
  assert.equal(codesMatch(`${CODE}x`, CODE), false);
  assert.equal(codesMatch("", CODE), false);
});

test("without a code only the hourly limit applies", () => {
  const now = clock();
  const guard = new RegistrationGuard({ maxNewPerHour: 2, now });
  assert.equal(guard.codeRequired, false);
  assert.equal(guard.check(undefined), null);
  guard.recordRegistration();
  guard.recordRegistration();
  assert.deepEqual(guard.check("anything"), {
    statusCode: 429,
    reason: "rate-limited",
    message: "too many new subscriptions, try again later",
    retryAfterSeconds: 3600,
  });
  now.advance(60 * 60 * 1000);
  assert.equal(guard.check(undefined), null);
});

test("the default limits", () => {
  assert.equal(MIN_CODE_LENGTH, 8);
  assert.equal(DEFAULT_MAX_NEW_PER_HOUR, 10);
  assert.equal(MAX_WRONG_CODES, 10);
  assert.equal(WRONG_CODE_WINDOW_MS, 10 * 60 * 1000);
  const guard = new RegistrationGuard();
  for (let count = 0; count < DEFAULT_MAX_NEW_PER_HOUR; count += 1) {
    assert.equal(guard.check(), null);
    guard.recordRegistration();
  }
  assert.equal(guard.check().reason, "rate-limited");
});

test("a required code is checked before the hourly limit", () => {
  const guard = new RegistrationGuard({ code: CODE, maxNewPerHour: 1, now: clock() });
  assert.equal(guard.codeRequired, true);
  assert.equal(guard.check(CODE), null);
  assert.equal(guard.check(` ${CODE}\t`), null);
  guard.recordRegistration();

  assert.equal(guard.check(undefined).reason, "code-required");
  assert.equal(guard.check("").reason, "code-required");
  assert.equal(guard.check(42).reason, "code-required");
  assert.equal(guard.check("wrong code").reason, "code-invalid");
  assert.equal(guard.check(CODE).reason, "rate-limited");
});

test("wrong codes pause the check, missing codes do not", () => {
  const now = clock();
  const guard = new RegistrationGuard({ code: CODE, now });

  for (let attempt = 0; attempt < 50; attempt += 1) {
    assert.equal(guard.check(undefined).reason, "code-required");
  }
  assert.equal(guard.codeLockMs(), 0);

  for (let attempt = 1; attempt <= MAX_WRONG_CODES; attempt += 1) {
    now.advance(1000);
    const refused = guard.check(`guess ${attempt}`);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.reason, "code-invalid");
    assert.equal(refused.lockStarted, attempt === MAX_WRONG_CODES);
  }

  const lockMs = WRONG_CODE_WINDOW_MS - (MAX_WRONG_CODES - 1) * 1000;
  assert.equal(guard.codeLockMs(), lockMs);
  assert.deepEqual(guard.check(CODE), {
    statusCode: 429,
    reason: "code-locked",
    message: "too many wrong registration codes, try again later",
    retryAfterSeconds: lockMs / 1000,
  });
  // Refused attempts are not recorded, so the pause does not extend itself.
  assert.equal(guard.check("another guess").reason, "code-locked");
  assert.equal(guard.codeLockMs(), lockMs);

  now.advance(lockMs);
  assert.equal(guard.codeLockMs(), 0);
  assert.equal(guard.check(CODE), null);
  // Nine wrong codes are still inside the window: the next one pauses again.
  assert.equal(guard.check("one more guess").lockStarted, true);
  assert.equal(guard.codeLockMs(), 1000);
});

test("the code does not show up when the guard is printed", () => {
  const guard = new RegistrationGuard({ code: CODE });
  assert.equal(JSON.stringify(guard).includes(CODE), false);
  assert.equal(util.inspect(guard, { depth: 5 }).includes(CODE), false);
  assert.equal(Object.keys(guard).includes("code"), false);
});
