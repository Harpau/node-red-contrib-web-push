"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DeviceSelectionError,
  describeDevice,
  describeDevices,
  parseDeviceSelection,
  selectEntries,
} = require("../lib/devices");
const { createSubscription } = require("./helpers/fixtures");

function entry(id, extra = {}) {
  return {
    ...createSubscription(),
    id,
    createdAt: "2026-01-02T10:00:00.000Z",
    updatedAt: "2026-01-02T11:00:00.000Z",
    ...extra,
  };
}

test("a device shows what lists need, never the keys or the endpoint", () => {
  const stored = entry("00000000000000a1", {
    ...createSubscription("web.push.apple.com"),
    name: "iPhone",
    appUrl: "https://nodered.example/push/",
    lastSuccessAt: "2026-01-03T08:00:00.000Z",
  });
  const device = describeDevice(stored);
  assert.deepEqual(device, {
    id: "00000000000000a1",
    name: "iPhone",
    endpointHost: "web.push.apple.com",
    blocked: false,
    createdAt: "2026-01-02T10:00:00.000Z",
    updatedAt: "2026-01-02T11:00:00.000Z",
    lastSuccessAt: "2026-01-03T08:00:00.000Z",
    failures: 0,
  });
  const text = JSON.stringify(device);
  for (const secret of [stored.endpoint, stored.keys.auth, stored.keys.p256dh, "nodered.example"]) {
    assert.equal(text.includes(secret), false);
  }

  // Failures are only described while the row of failures lasts.
  const failing = describeDevice(entry("00000000000000a2", {
    blocked: true,
    failures: 3,
    lastFailureAt: "2026-01-03T09:00:00.000Z",
    lastError: "push service answered HTTP 403",
  }));
  assert.deepEqual(failing, {
    id: "00000000000000a2",
    endpointHost: "fcm.googleapis.com",
    blocked: true,
    createdAt: "2026-01-02T10:00:00.000Z",
    updatedAt: "2026-01-02T11:00:00.000Z",
    failures: 3,
    lastFailureAt: "2026-01-03T09:00:00.000Z",
    lastError: "push service answered HTTP 403",
  });
  const recovered = describeDevice(entry("00000000000000a3", { failures: 0, lastFailureAt: "x", lastError: "old" }));
  assert.equal("lastError" in recovered, false);
  assert.equal("lastFailureAt" in recovered, false);

  // An entry that was edited by hand still gives a device.
  assert.deepEqual(describeDevice({ endpoint: "not a url", id: "00000000000000a4", name: 5, failures: "many", blocked: "yes" }), {
    id: "00000000000000a4",
    endpointHost: "invalid",
    blocked: false,
    failures: 0,
  });
});

test("devices are listed by the time they registered", () => {
  const devices = describeDevices([
    entry("00000000000000b2", { createdAt: "2026-02-01T00:00:00.000Z" }),
    entry("00000000000000b3", { createdAt: "2026-01-01T00:00:00.000Z" }),
    entry("00000000000000b1", { createdAt: "2026-01-01T00:00:00.000Z" }),
    entry("00000000000000b4", { createdAt: undefined }),
  ]);
  // The same moment: the order of the store, which is the order they came in.
  assert.deepEqual(devices.map((device) => device.id), ["00000000000000b4", "00000000000000b3", "00000000000000b1", "00000000000000b2"]);
});

test("reads a selection of devices from a string or a list", () => {
  assert.deepEqual(parseDeviceSelection("Kitchen"), [{ text: "Kitchen" }]);
  assert.deepEqual(parseDeviceSelection(" Kitchen , Hall,,"), [{ text: "Kitchen" }, { text: "Hall" }]);
  // In a list a name may contain a comma.
  assert.deepEqual(parseDeviceSelection(["Phone, old", " Hall "]), [{ text: "Phone, old" }, { text: "Hall" }]);
  // Devices as lists return them select by their id.
  assert.deepEqual(parseDeviceSelection([{ id: "00000000000000c1", name: "Hall" }, "Kitchen"]), [{ id: "00000000000000c1" }, { text: "Kitchen" }]);
  // One device alone, such as the payload of a subscribe event, needs no list around it.
  assert.deepEqual(parseDeviceSelection({ id: "00000000000000c1", name: "Hall", endpointHost: "fcm.googleapis.com" }), [{ id: "00000000000000c1" }]);

  // Nothing named is an error, never "everyone".
  for (const empty of ["", "  ", " , ,", []]) {
    assert.throws(() => parseDeviceSelection(empty), (error) => {
      assert.ok(error instanceof DeviceSelectionError);
      assert.equal(error.message, "msg.devices names no device");
      return true;
    }, JSON.stringify(empty));
  }
  assert.throws(() => parseDeviceSelection("", "Devices"), /^DeviceSelectionError: Devices names no device$/);
  assert.throws(() => parseDeviceSelection(["Kitchen", ""]), /^DeviceSelectionError: msg\.devices contains an empty name$/);
  assert.throws(() => parseDeviceSelection(["Kitchen", "   "]), /contains an empty name/);
  for (const invalid of [undefined, null, 5, true, {}, { name: "Hall" }, { id: "" }, { id: 7 }, [5], [null], [{}], [{ id: "" }], [{ id: 7 }], [["Kitchen"]], [[{ id: "00000000000000c1" }]]]) {
    assert.throws(() => parseDeviceSelection(invalid), /^DeviceSelectionError: msg\.devices must be a name, a list of names or a list of devices$/, JSON.stringify(invalid));
  }
  assert.throws(() => parseDeviceSelection(Array.from({ length: 1001 }, (_, index) => `d${index}`)), /names more than 1000 devices/);
});

test("finds devices by name without regard to case, and by id", () => {
  const kitchen = entry("00000000000000d1", { name: "Küche" });
  const hall = entry("00000000000000d2", { name: "Hall" });
  const secondHall = entry("00000000000000d3", { name: "hall " });
  const nameless = entry("00000000000000d4");
  const entries = [kitchen, hall, secondHall, nameless];
  const select = (value) => {
    const { matched, unknown } = selectEntries(entries, parseDeviceSelection(value));
    return { ids: matched.map((found) => found.id.slice(-2)), unknown };
  };

  assert.deepEqual(select("KÜCHE"), { ids: ["d1"], unknown: [] });
  // "ü" typed as u with a combining mark is the same name.
  assert.deepEqual(select("Ku\u0308che"), { ids: ["d1"], unknown: [] });
  // Several devices may share a name.
  assert.deepEqual(select("HALL"), { ids: ["d2", "d3"], unknown: [] });
  // The result follows the order of the store, and no device appears twice.
  assert.deepEqual(select(["hall", "Küche", "Hall", "00000000000000d2"]), { ids: ["d1", "d2", "d3"], unknown: [] });
  // An id selects exactly one device, also one without a name.
  assert.deepEqual(select("00000000000000d4"), { ids: ["d4"], unknown: [] });
  assert.deepEqual(select([{ id: "00000000000000d3" }]), { ids: ["d3"], unknown: [] });
  // An id is no name pattern: it has to match as it is.
  assert.deepEqual(select("00000000000000D4"), { ids: [], unknown: ["00000000000000D4"] });
  // What matches nothing is reported once, as it was written.
  assert.deepEqual(select(["Hall", "Garage", " Garage", { id: "ffffffffffffffff" }]), { ids: ["d2", "d3"], unknown: ["Garage", "ffffffffffffffff"] });
  // A device object selects by its id only, not by a name it carries.
  assert.deepEqual(select([{ id: "ffffffffffffffff", name: "Hall" }]), { ids: [], unknown: ["ffffffffffffffff"] });
  // A device without a name is not found by an empty-looking name.
  assert.deepEqual(selectEntries([nameless, entry("00000000000000d5", { name: "" })], [{ text: "undefined" }, { text: "null" }]).matched, []);
});

test("a name in the form of an id never answers to that id", () => {
  // Names are chosen by the devices. One that names itself like the id of
  // another device must not get what a flow sends to that id.
  const target = entry("00000000000000e1", { name: "Phone" });
  const imitator = entry("00000000000000e2", { name: "00000000000000e1" });
  const ids = (value, entries = [target, imitator]) => {
    const { matched, unknown } = selectEntries(entries, parseDeviceSelection(value));
    return { ids: matched.map((found) => found.id), unknown };
  };
  assert.deepEqual(ids([{ id: "00000000000000e1" }]), { ids: ["00000000000000e1"], unknown: [] });
  assert.deepEqual(ids("00000000000000e1"), { ids: ["00000000000000e1"], unknown: [] });
  assert.deepEqual(ids(["00000000000000e1"]), { ids: ["00000000000000e1"], unknown: [] });
  // Also once the device with that id is gone: the text stays an id.
  assert.deepEqual(ids("00000000000000e1", [imitator]), { ids: [], unknown: ["00000000000000e1"] });
  // The imitator is still found by its own id, and by a name of another form.
  assert.deepEqual(ids("00000000000000e2"), { ids: ["00000000000000e2"], unknown: [] });
  assert.deepEqual(ids("phone"), { ids: ["00000000000000e1"], unknown: [] });
  // Upper case is not the form of an id, so this is a name like any other.
  assert.deepEqual(ids("00000000000000E1"), { ids: ["00000000000000e2"], unknown: [] });
});
