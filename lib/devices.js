"use strict";

const { ID_PATTERN, failureCount } = require("./subscription-store");
const { endpointHost } = require("./subscriptions");

// A "device" is what lists show of a stored subscription. It never carries
// the keys or the endpoint, which is the address that reaches the device.

const MAX_SELECTORS = 1000;

class DeviceSelectionError extends Error {
  constructor(message) {
    super(message);
    this.name = "DeviceSelectionError";
  }
}

function optionalTime(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The public view of one stored subscription. */
function describeDevice(entry) {
  const failures = failureCount(entry);
  const device = {
    id: entry.id,
    name: typeof entry.name === "string" && entry.name !== "" ? entry.name : undefined,
    endpointHost: endpointHost(entry.endpoint),
    blocked: entry.blocked === true,
    createdAt: optionalTime(entry.createdAt),
    updatedAt: optionalTime(entry.updatedAt),
    lastSuccessAt: optionalTime(entry.lastSuccessAt),
    failures,
  };
  if (failures > 0) {
    device.lastFailureAt = optionalTime(entry.lastFailureAt);
    device.lastError = typeof entry.lastError === "string" ? entry.lastError : undefined;
  }
  for (const key of Object.keys(device)) {
    if (device[key] === undefined) {
      delete device[key];
    }
  }
  return device;
}

/**
 * All devices of a store, oldest registration first. Devices that registered
 * at the same moment keep the order they have in the store.
 */
function describeDevices(entries) {
  const time = (device) => String(device.createdAt || "");
  // The times are ISO strings in UTC, so comparing the texts compares the times.
  return entries
    .map(describeDevice)
    .sort((a, b) => (time(a) < time(b) ? -1 : Number(time(a) > time(b))));
}

/** Names are compared without regard to case and surrounding white space. */
function nameKey(name) {
  return String(name).normalize("NFC").trim().toLowerCase();
}

/** A device object as lists and the events of the subscribe node carry it. */
function isDevice(item) {
  return Boolean(item) && typeof item === "object" && !Array.isArray(item) && typeof item.id === "string" && item.id !== "";
}

/**
 * Reads a selection of devices: a string with names or ids separated by
 * commas, or an array with one name or id per item. An item may also be a
 * device object as lists return it, which selects by its `id`; one such
 * object alone is a selection as well.
 * Returns a list of `{ id }` and `{ text }` selectors, never an empty one.
 */
function parseDeviceSelection(value, source = "msg.devices") {
  let items;
  if (typeof value === "string") {
    items = value.split(",");
  } else if (Array.isArray(value)) {
    items = value;
  } else if (isDevice(value)) {
    items = [value];
  } else {
    throw new DeviceSelectionError(`${source} must be a name, a list of names or a list of devices`);
  }
  if (items.length > MAX_SELECTORS) {
    throw new DeviceSelectionError(`${source} names more than ${MAX_SELECTORS} devices`);
  }

  const selectors = [];
  for (const item of items) {
    if (typeof item === "string") {
      const text = item.trim();
      if (text !== "") {
        selectors.push({ text });
      } else if (Array.isArray(value)) {
        throw new DeviceSelectionError(`${source} contains an empty name`);
      }
    } else if (isDevice(item)) {
      selectors.push({ id: item.id });
    } else {
      throw new DeviceSelectionError(`${source} must be a name, a list of names or a list of devices`);
    }
  }
  // An empty selection is an error instead of "everyone": a variable that
  // turned out empty must not send to all devices.
  if (selectors.length === 0) {
    throw new DeviceSelectionError(`${source} names no device`);
  }
  return selectors;
}

/**
 * Finds the stored entries a selection names. A text in the form of an id
 * selects the entry with that id and nothing else: devices choose their
 * names themselves, and a name must not answer to the id of another device.
 * Any other text selects every entry with that name, so several devices may
 * share a name. Returns the entries in the order of the store and the
 * selectors that matched nothing.
 */
function selectEntries(entries, selectors) {
  const selected = new Set();
  const unknown = [];
  for (const selector of selectors) {
    const id = selector.id !== undefined || !ID_PATTERN.test(selector.text) ? selector.id : selector.text;
    const key = id === undefined ? nameKey(selector.text) : undefined;
    let found = false;
    for (const entry of entries) {
      const matches = id !== undefined
        ? entry.id === id
        : typeof entry.name === "string" && entry.name !== "" && nameKey(entry.name) === key;
      if (matches) {
        selected.add(entry);
        found = true;
      }
    }
    if (!found) {
      const label = selector.id !== undefined ? selector.id : selector.text;
      if (!unknown.includes(label)) {
        unknown.push(label);
      }
    }
  }
  return { matched: entries.filter((entry) => selected.has(entry)), unknown };
}

module.exports = {
  DeviceSelectionError,
  describeDevice,
  describeDevices,
  parseDeviceSelection,
  selectEntries,
};
