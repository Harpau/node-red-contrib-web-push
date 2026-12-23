"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  createCertificate,
  eventually,
  launchBrowser,
  openPage,
  reasonToSkip,
  startPushService,
  startTlsFront,
} = require("../helpers/browser");
const { findNodeRed, startNodeRed } = require("../helpers/node-red-instance");
const { readQr } = require("../helpers/qr-reader");

// The dialogs of the nodes in the editor of a real Node-RED, opened in a real
// Chromium, in both languages of the package. Nothing else runs the code in
// the .html files of the nodes together with the editor around it: what the
// dialogs show, whether it fits, and what they save.

const skip = reasonToSkip();
const LANGUAGES = [
  { catalog: "en-US", locale: "en-US" },
  { catalog: "de", locale: "de-DE" },
];
const NODES = ["web-push-config", "web-push-devices", "web-push-send", "web-push-subscribe"];
// The longest name that a device can have, in the widest letter and without
// a place to break, and a name with everything that must not take effect:
// markup, a placeholder and a reference of the translation library.
const LONG_NAME = "W".repeat(64);
const TRICKY_NAME = '<img src=x onerror="nameRan=1"> __host__ $t(devices.none)';

/** The texts of the dialogs in one language, by their keys: text("web-push-config.label.clickUrl"). */
function textsOf(language) {
  const dir = path.join(__dirname, "..", "..", "nodes", "locales", language);
  const catalog = Object.assign({}, ...NODES.map((name) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"))));
  return (key, values = {}) => {
    const found = key.split(".").reduce((entry, part) => entry?.[part], catalog);
    assert.equal(typeof found, "string", `there is no text for ${key}`);
    return found.replace(/__(\w+)__/g, (placeholder, name) => (name in values ? String(values[name]) : placeholder));
  };
}

/** Waits until the dialog has slid in and has its final width. */
async function standsStill(page) {
  let before = null;
  for (;;) {
    const now = await page.evaluate(() => {
      const box = [...document.querySelectorAll(".red-ui-tray")].at(-1).getBoundingClientRect();
      return `${box.left} ${box.width}`;
    });
    if (now === before) {
      return;
    }
    before = now;
    await page.waitForTimeout(150);
  }
}

async function openDialog(page, id) {
  await page.evaluate((nodeId) => {
    const node = RED.nodes.node(nodeId);
    if (node.type === "web-push config") {
      RED.editor.editConfig("", node.type, node.id);
    } else {
      RED.editor.edit(node);
    }
  }, id);
  await page.waitForSelector("#dialog-form, #node-config-dialog-edit-form", { state: "visible" });
  await standsStill(page);
}

/** Leaves the open dialog with "Done" ("ok") or "Cancel" ("cancel"). */
async function closeDialog(page, button) {
  await page.click(`#node-dialog-${button}:visible, #node-config-dialog-${button}:visible`);
  await page.waitForFunction(() => document.querySelectorAll(".red-ui-tray").length === 0);
}

// Runs in the page. How wide the open dialog is, the texts it takes from the
// catalogs, and everything about it that a person would call broken.
function lookAtDialog() {
  const tray = [...document.querySelectorAll(".red-ui-tray")].at(-1);
  // What a person sees of the dialog. Its content can be wider than that:
  // Node-RED makes it as wide as its longest line, also in a window that has
  // no room for it.
  const wrapper = tray.querySelector(".red-ui-tray-body-wrapper");
  const left = wrapper.getBoundingClientRect().left + wrapper.clientLeft;
  const right = Math.min(left + wrapper.clientWidth, window.innerWidth);
  const flaws = left < 0 ? ["the dialog begins outside the window"] : [];
  const texts = [];
  for (const element of tray.querySelectorAll("#dialog-form *, #node-config-dialog-edit-form *")) {
    const name = element.id || element.className || element.tagName;
    const [, attribute, key] = /^(?:\[([a-z-]+)\])?(web-push-.+)$/.exec(element.getAttribute("data-i18n") || "") || [];
    if (key) {
      const text = !attribute ? element.textContent : attribute === "html" ? element.innerHTML : element.getAttribute(attribute);
      texts.push([key, text]);
    }
    if (!element.checkVisibility()) {
      continue;
    }
    const box = element.getBoundingClientRect();
    if (box.width > 0 && (box.left < left - 0.5 || box.right > right + 0.5)) {
      flaws.push(`${name} is cut off`);
    }
    if (element.matches(".form-tips, .web-push-hint") && element.innerText.trim() === "") {
      flaws.push(`${name} is an empty box`);
    }
    if (element.matches("select")) {
      const style = getComputedStyle(element);
      const context = document.createElement("canvas").getContext("2d");
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const ARROW = 20;
      const room = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - ARROW;
      for (const option of element.options) {
        if (context.measureText(option.textContent).width > room) {
          flaws.push(`${name} has no room for "${option.textContent}"`);
        }
      }
    }
  }
  return { width: tray.getBoundingClientRect().width, texts, flaws };
}

// Runs in the page. The QR code of the subscribe dialog as rows of modules,
// read from the picture that the dialog shows, or null where it shows none.
function modulesOfQrCode() {
  const canvas = document.getElementById("web-push-subscribe-qr");
  if (!canvas.checkVisibility()) {
    return null;
  }
  const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  const isDark = (x, y) => data[4 * (y * canvas.width + x)] < 128;
  // A margin of four modules surrounds the code: the first dark point tells how large a module is.
  let first = 0;
  while (first < canvas.width && !isDark(first, first)) {
    first += 1;
  }
  const scale = first / 4;
  const size = canvas.width / scale - 8;
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (__, col) => isDark((col + 4) * scale, (row + 4) * scale)));
}

for (const { catalog, locale } of LANGUAGES) {
  test(`the dialogs in the editor, browser with the language ${locale}`, { skip, timeout: 300_000 }, async (t) => {
    const text = textsOf(catalog);
    const certificate = createCertificate();
    t.after(() => certificate.remove());
    const pushService = await startPushService(certificate);
    t.after(() => pushService.stop());
    const instance = await startNodeRed({
      redJs: findNodeRed(),
      config: { pushServices: pushService.host },
      env: { NODE_EXTRA_CA_CERTS: certificate.certFile },
      moreNodes: [
        // A dialog of Node-RED itself, with a box of the kind that ours have.
        { id: "file", type: "file", z: "tab1", name: "", filename: "", filenameType: "str", x: 300, y: 700, wires: [[]] },
        // Another page and an HTTP In node. Node-RED takes their paths without
        // the slash at the front and with one at the end, too.
        { id: "sub2", type: "web-push subscribe", z: "tab1", name: "Garden", config: "cfg1", path: "garden/", title: "", language: "en", maxNewPerHour: 10, x: 120, y: 700, wires: [[]] },
        { id: "in-kitchen", type: "http in", z: "tab1", name: "Kitchen", url: "kitchen/", method: "get", upload: false, swaggerDoc: "", x: 120, y: 730, wires: [[]] },
        // Switched off, one by itself and one with its flow: they answer nobody.
        { id: "off", type: "http in", z: "tab1", d: true, name: "", url: "/switched-off", method: "get", upload: false, swaggerDoc: "", x: 120, y: 760, wires: [[]] },
        { id: "tab2", type: "tab", label: "Switched off", disabled: true },
        { id: "off-tab", type: "http in", z: "tab2", name: "", url: "/other-flow", method: "get", upload: false, swaggerDoc: "", x: 120, y: 80, wires: [[]] },
      ],
    });
    t.after(() => instance.stop());
    const front = await startTlsFront(instance.port, certificate);
    t.after(() => front.stop());
    const browser = await launchBrowser();
    t.after(() => browser.close());

    async function openEditor({ secure = false, width = 1400 } = {}) {
      const editor = await openPage(browser, { locale, viewport: { width, height: 1000 }, ignoreHTTPSErrors: true });
      const address = secure ? `https://127.0.0.1:${front.port}` : `http://127.0.0.1:${instance.port}`;
      await editor.page.goto(address);
      await editor.page.waitForSelector("#sub1", { timeout: 60_000 });
      return { ...editor, address };
    }

    // Three devices, each with a push service that belongs to this test.
    const devices = [];
    for (const name of ["Phone", LONG_NAME, TRICKY_NAME]) {
      const subscription = pushService.subscribe();
      devices.push(subscription);
      const answer = await instance.request({
        method: "POST",
        path: "/push/subscribe",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: { endpoint: subscription.endpoint, keys: subscription.keys }, name }),
      });
      assert.equal(answer.status, 201, answer.text);
    }
    const listedNames = (page) => page.locator(".web-push-config-device-name").allTextContents();

    for (const width of [1400, 900]) {
      await t.test(`every dialog shows its texts in this language and all of its content, in a window of ${width} pixels`, async () => {
        const { context, page, problems } = await openEditor({ width });
        await openDialog(page, "file");
        const usual = await page.evaluate(lookAtDialog);
        await closeDialog(page, "cancel");
        const look = async (state) => {
          await standsStill(page);
          const dialog = await page.evaluate(lookAtDialog);
          assert.deepEqual(dialog.flaws, [], state);
          assert.ok(dialog.width <= usual.width, `${state}: ${dialog.width} pixels wide, a dialog of Node-RED only ${usual.width}`);
          for (const [key, shown] of dialog.texts) {
            assert.equal(shown, text(key), state);
          }
        };

        await openDialog(page, "cfg1");
        await eventually(async () => (await listedNames(page)).length, 3);
        await look("config");
        await page.click("#web-push-config-generate");
        await page.click(`.red-ui-notification button:text-is("${text("web-push-config.keys.replace")}")`);
        await page.waitForSelector("#web-push-config-generate-message", { state: "visible" });
        await look("config with new keys");
        await page.locator(".web-push-config-device", { hasText: LONG_NAME }).getByText(text("web-push-config.devices.rename")).click();
        await look("config, renaming the device with the longest name");
        await closeDialog(page, "cancel");

        await openDialog(page, "sub1");
        await look("subscribe");
        await page.fill("#node-input-publicUrl", `https://nodered.${"very-long-name-of-a-host.".repeat(6)}example.com`);
        await page.waitForSelector("#web-push-subscribe-qr", { state: "visible" });
        await look("subscribe with a long address");
        await page.fill("#node-input-publicUrl", "http://nodered.example.com");
        await page.fill("#node-input-path", "/test-flow/devices");
        await page.fill("#node-input-code", "short");
        await look("subscribe with three warnings");
        await closeDialog(page, "cancel");

        await openDialog(page, "send");
        await look("send");
        await page.evaluate(() => $("#node-input-title").typedInput("type", "env"));
        await look("send with a title from an environment variable");
        await closeDialog(page, "cancel");

        await openDialog(page, "devices-change");
        await look("devices");
        await closeDialog(page, "cancel");

        assert.deepEqual(problems, []);
        await context.close();
      });
    }

    await t.test("the subscribe dialog offers a link and a QR code for an address that devices can use, and says when it has none", async () => {
      const shown = async (page) => {
        const modules = await page.evaluate(modulesOfQrCode);
        const { link, hint } = await page.evaluate(() => {
          const element = document.getElementById("web-push-subscribe-link");
          return {
            link: element.checkVisibility() ? element.href : null,
            // Only what is visible: there is one hint for each kind of editor.
            hint: $("#node-input-publicUrl").closest(".form-row").find(".web-push-hint")[0].innerText.replace(/\s+/g, " ").trim(),
          };
        });
        return { link, qr: modules && readQr(modules).text, hint };
      };
      const hint = (version) => text(`web-push-subscribe.hint.${version}`);

      // Loaded without HTTPS, the editor does not know an address for devices.
      const plain = await openEditor();
      await openDialog(plain.page, "sub1");
      assert.deepEqual(await shown(plain.page), { link: null, qr: null, hint: hint("publicUrlNeeded") });
      await plain.page.fill("#node-input-publicUrl", "https://nodered.example.com/");
      const typed = "https://nodered.example.com/push/";
      await eventually(() => shown(plain.page), { link: typed, qr: typed, hint: hint("publicUrlNeeded") });
      await plain.context.close();

      // Loaded with HTTPS, its own address stands in for the empty field.
      const secure = await openEditor({ secure: true });
      await openDialog(secure.page, "sub1");
      const own = `${secure.address}/push/`;
      await eventually(() => shown(secure.page), { link: own, qr: own, hint: hint("publicUrlEditor") });
      await secure.page.fill("#node-input-path", "/garden/alerts");
      const moved = `${secure.address}/garden/alerts/`;
      await eventually(() => shown(secure.page), { link: moved, qr: moved, hint: hint("publicUrlEditor") });
      await secure.context.close();
    });

    // From here on in one editor, in the order in which a person might work.
    const { page, problems } = await openEditor();

    await t.test("the subscribe dialog names the node that uses the same path", async () => {
      const warning = page.locator("#web-push-subscribe-path-conflict");
      await openDialog(page, "sub1");
      // Its own path is the one that a node may use.
      assert.equal(await page.inputValue("#node-input-path"), "/push");
      assert.equal(await warning.isVisible(), false);
      for (const [path, id] of [["test-flow/Devices/", "in-list"], ["/garden", "sub2"], ["/kitchen", "in-kitchen"]]) {
        await page.fill("#node-input-path", path);
        const other = await page.evaluate((nodeId) => RED.utils.getNodeLabel(RED.nodes.node(nodeId)), id);
        assert.equal(await warning.innerText(), text("web-push-subscribe.hint.pathInUse", { node: other }), path);
      }
      // Free: a path that nobody has, one that is only used to send something
      // to, and the ones of nodes that are switched off.
      for (const path of ["/test-flow/other", "/test-flow/send", "/switched-off", "/other-flow"]) {
        await page.fill("#node-input-path", path);
        assert.equal(await warning.isVisible(), false, path);
      }
      await closeDialog(page, "cancel");
    });

    await t.test("the config dialog lists the devices and changes them at once", async () => {
      const row = (name) => page.locator(".web-push-config-device").filter({ has: page.getByText(name, { exact: true }) });
      const press = (name, button) => row(name).locator("button", { hasText: text(`web-push-config.devices.${button}`) }).click();
      const note = (name) => row(name).locator(".web-push-config-device-note");

      await openDialog(page, "cfg1");
      await eventually(() => listedNames(page), ["Phone", LONG_NAME, TRICKY_NAME]);
      assert.equal(await page.locator("#web-push-config-devices img").count(), 0);
      assert.equal(await page.evaluate(() => typeof window.nameRan), "undefined");

      await press("Phone", "rename");
      await row("Phone").locator("input").fill("Kitchen tablet");
      await row("Phone").locator("input").press("Enter");
      await eventually(() => listedNames(page), ["Kitchen tablet", LONG_NAME, TRICKY_NAME]);
      assert.equal(await note("Kitchen tablet").innerText(), text("web-push-config.devices.renamed"));

      await press("Kitchen tablet", "test");
      await eventually(
        () => note("Kitchen tablet").allTextContents(),
        [text("web-push-config.devices.testAccepted", { host: pushService.host, status: 201 })],
      );
      assert.equal(devices[0].received().length, 1);

      const stored = () => instance.stored().map(({ name, blocked }) => ({ name, blocked: blocked === true }));
      await press(LONG_NAME, "block");
      await eventually(() => note(LONG_NAME).allTextContents(), [text("web-push-config.devices.nowBlocked")]);
      assert.equal(await row(LONG_NAME).locator(".web-push-config-device-blocked").innerText(), text("web-push-config.devices.blocked"));
      assert.deepEqual(stored(), [
        { name: "Kitchen tablet", blocked: false },
        { name: LONG_NAME, blocked: true },
        { name: TRICKY_NAME, blocked: false },
      ]);

      // Here the name stands inside a sentence of the catalog.
      const device = text("web-push-config.devices.named", { name: TRICKY_NAME, host: pushService.host });
      await press(TRICKY_NAME, "remove");
      const question = page.locator(".red-ui-notification", { hasText: text("web-push-config.devices.removeEffect") });
      assert.equal(await question.locator("p").first().textContent(), text("web-push-config.devices.removeQuestion", { device }));
      await question.getByText(text("web-push-config.devices.removeConfirm"), { exact: true }).click();
      await eventually(() => listedNames(page), ["Kitchen tablet", LONG_NAME]);
      assert.equal(await page.locator(".web-push-config-devices-message").textContent(), text("web-push-config.devices.removed", { device }));
      assert.deepEqual(stored(), [{ name: "Kitchen tablet", blocked: false }, { name: LONG_NAME, blocked: true }]);
      await closeDialog(page, "cancel");
    });

    await t.test("a setting that the runtime refuses is marked, with a text that says what the field expects", async () => {
      const marked = () => page.locator("#dialog-form .input-error:visible, #node-config-dialog-edit-form .input-error:visible").count();
      const errorsOf = (id) => page.evaluate((nodeId) => RED.nodes.node(nodeId).validationErrors, id);

      await openDialog(page, "cfg1");
      assert.equal(await marked(), 0);
      await page.fill("#node-config-input-clickUrl", "dashboard");
      await page.fill("#node-config-input-pushServices", "push.example.com, http://push.example.org");
      // The helper starts with a node of an older version: the dialog offers the default.
      assert.equal(await page.inputValue("#node-config-input-historySize"), "20");
      await page.fill("#node-config-input-historySize", "101");
      await page.press("#node-config-input-historySize", "Tab");
      await eventually(marked, 3);
      await closeDialog(page, "ok");
      assert.deepEqual(
        await errorsOf("cfg1"),
        [text("web-push-config.invalid.historySize"), text("web-push-config.invalid.clickUrl"), text("web-push-config.invalid.pushServices")],
      );

      await openDialog(page, "send");
      await page.locator(".form-row", { has: page.locator("#node-input-url") }).locator(".red-ui-typedInput-input").fill("dashboard");
      await closeDialog(page, "ok");
      // The send node is marked for its config node as well, which is still wrong.
      assert.deepEqual(await errorsOf("send"), ["config", text("web-push-send.invalid.url")]);
    });

    await t.test("what the dialogs save is what Node-RED runs after the deploy", async () => {
      await openDialog(page, "cfg1");
      await page.fill("#node-config-input-clickUrl", "/dashboard");
      await page.fill("#node-config-input-pushServices", `${pushService.host}, push.example.com`);
      await page.fill("#node-config-input-historySize", "0");
      const before = await page.inputValue("#node-config-input-publicKey");
      const question = page.locator(".red-ui-notification", { hasText: text("web-push-config.keys.replaceQuestion") });
      await page.click("#web-push-config-generate");
      await question.getByText(text("web-push-config.keys.cancel"), { exact: true }).click();
      await eventually(() => question.count(), 0);
      assert.equal(await page.inputValue("#node-config-input-publicKey"), before);
      await page.click("#web-push-config-generate");
      await question.getByText(text("web-push-config.keys.replace"), { exact: true }).click();
      await eventually(() => page.locator("#web-push-config-generate-message").innerText(), text("web-push-config.keys.generated"));
      const publicKey = await page.inputValue("#node-config-input-publicKey");
      assert.notEqual(publicKey, before);
      await closeDialog(page, "ok");

      await openDialog(page, "sub1");
      await page.click("#web-push-subscribe-generate-code");
      const code = await page.inputValue("#node-input-code");
      assert.match(code, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
      await closeDialog(page, "ok");

      await openDialog(page, "send");
      await page.locator(".form-row", { has: page.locator("#node-input-url") }).locator(".red-ui-typedInput-input").fill("/dashboard/laundry");
      await page.evaluate(() => $("#node-input-title").typedInput("type", "msg").typedInput("value", "heading"));
      // The node comes from a flow that was saved before there was this choice.
      assert.equal(await page.inputValue("#node-input-tapOpens"), "list");
      await page.selectOption("#node-input-tapOpens", "url");
      await closeDialog(page, "ok");
      await openDialog(page, "send");
      assert.equal(await page.inputValue("#node-input-tapOpens"), "url");
      await closeDialog(page, "cancel");

      const deployed = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/flows");
      await page.click("#red-ui-header-button-deploy");
      assert.equal((await deployed).status(), 200);

      const nodes = (await instance.request({ path: "/flows" })).json();
      const settings = (id, ...names) => names.map((name) => nodes.find((node) => node.id === id)[name]);
      assert.deepEqual(
        settings("cfg1", "publicKey", "historySize", "clickUrl", "pushServices"),
        [publicKey, "0", "/dashboard", `${pushService.host}, push.example.com`],
      );
      assert.deepEqual(settings("send", "title", "titleType", "url", "urlType", "tapOpens"), ["heading", "msg", "/dashboard/laundry", "str", "url"]);
      // The page has the new key, so the private key arrived with it: a pair that does not match is refused.
      await eventually(async () => {
        const html = (await instance.request({ path: "/push/" })).text;
        const config = JSON.parse(/<script id="web-push-config" type="application\/json">(.*?)<\/script>/s.exec(html)?.[1] ?? "{}");
        return { publicKey: config.publicKey, codeRequired: config.codeRequired, history: config.history };
      }, { publicKey, codeRequired: true, history: false });
      const subscribe = (host, body) => instance.request({
        method: "POST",
        path: "/push/subscribe",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: { endpoint: `https://${host}/new-device`, keys: devices[0].keys }, ...body }),
      });
      assert.equal((await subscribe("push.example.com", {})).json().reason, "code-required");
      assert.equal((await subscribe("push.example.com", { code })).status, 201);
      assert.equal((await subscribe("push.example.org", { code })).json().reason, "unknown-push-service");
    });

    assert.deepEqual(problems, []);
  });
}
