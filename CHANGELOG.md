# Changelog

## 0.4.0 (unreleased)

### Added

- The subscribe app has its own icon: a white bell with a golden dot on
  Node-RED red. Until now the iOS home screen showed the first letter of the
  title, because the package only had an SVG icon.
  - The icon for the iOS home screen is part of the page itself, as a data URL.
    Safari fetches icons without a login, so behind `httpNodeAuth` or a login
    proxy an icon file would not arrive.
  - The web app manifest names PNG icons of 192 and 512 pixels and a
    `maskable` one, which three new routes serve: `GET <path>/icon-192.png`,
    `GET <path>/icon-512.png` and `GET <path>/icon-maskable-512.png`.
  - `GET <path>/icon.svg` serves the new drawing for browser tabs.

  A home screen app that was added with an earlier version keeps its icon
  until it is removed and added again.

### Changed

- The Content-Security-Policy of the page also allows images from data URLs
  (`img-src 'self' data:`), which the embedded icon needs. Scripts, styles and
  connections are restricted as before.
- The manifest no longer names the SVG icon.

## 0.3.1 (2026-12-20, not published to npm)

### Fixed

- The name that a device suggests when the page is added to the home screen
  was cut after 12 characters, also in the middle of a word. The web app
  manifest now carries the full **App title** as `short_name`, which iOS takes
  as it is. A home screen app that was added with the cut name keeps it until
  it is removed and added again.

## 0.3.0 (2026-12-20, not published to npm)

Fixes errors that a review of version 0.1.0 found. Existing subscriptions, keys
and flows keep working. Flows that compare the status text of the send node or
the `error` texts in `msg.webPush` have to be adapted, see *Changed*.

### Fixed

- The device name was lost as soon as a device opened the page again, and when
  its browser renewed the subscription. The store now keeps what such a
  refresh or replacement does not bring, and the `updated` message carries the
  stored name. A name that is already lost comes back when the device disables
  notifications on the page and enables them again with the name entered.
- The badge count (`badge`) had no effect in Safari 26 and later. It is now
  sent as `app_badge` next to `notification`, where these versions read it, and
  still inside it for Safari 18.4 to 18.6. The service worker reads both.
- Chrome Beta, Dev and Canary could not subscribe. Their push service
  `jmt17.google.com` is now on the allowlist, by its exact name only.
- VAPID keys pasted with `=` padding or white space passed the check of the
  config node, but every send failed. Such keys are now cleaned.
- A subscription file that could not be parsed blocked the subscribe and the
  send node until Node-RED was restarted. Such a file is now renamed to
  `<config-node-id>.json.broken-<time>` with a warning in the log, and the
  store starts empty. Any other read error is tried again on the next call.

### Changed

- `web-push send`: the status shows the result of the last message with its
  day and time, such as `sent 2 at 20 Dec 14:32:05`, instead of totals since
  the last deploy. A single failure no longer leaves the node yellow.
- `web-push send`: failures on this machine are no longer reported as
  `push service not reachable`. `msg.webPush` names them
  (`push message could not be prepared`, `web-push library could not be loaded`,
  `subscription store could not be read`), and the Node-RED log gives the
  cause, with key material and endpoints replaced by `[redacted]`. Network
  errors carry their code, such as `push service not reachable (ENOTFOUND)`.
- `web-push config`: the public and the private key have to come from the same
  pair, and the subject has to be a valid URL. Before, such a configuration
  counted as valid and every send failed.
- Subscriptions whose `p256dh` key is no point on the P-256 curve are refused
  when a device subscribes. A stored entry of that kind is named in
  `msg.webPush.results` and in the log.
- `web-push subscribe`: a failure of the subscription file is written to the
  log with its cause, once per cause. The node works again without a deploy
  when the cause is gone.
- `web-push config`: **Generate VAPID keys** asks before it replaces keys that
  are already entered.

## 0.2.0 (2026-12-20, not published to npm)

Secures the subscription page. Existing subscriptions and flows keep working;
the new settings start with their defaults.

### Added

- `web-push subscribe`: optional registration code (**Reg. code**, stored as a
  credential, at least 8 characters). New devices have to enter it on the
  page; known devices refresh or replace their subscription without it. Ten
  wrong codes pause the registration of new devices for up to ten minutes.
- `web-push subscribe`: limit for new devices per hour (**New per hour**,
  default 10, `0` for no limit).
- Refusals of the subscribe route carry a `reason` (`code-required`,
  `code-invalid`, `code-locked`, `rate-limited`) and, where it applies, a
  `Retry-After` header. The page shows them in its own language.
- Integration tests that run the package in a real Node-RED
  (`npm run test:integration`), and tests for the page script.

### Changed

- `web-push config`: **Max. subscriptions** defaults to 20 instead of 1000.
  Nodes that already store a value keep it.
- The page offers to subscribe again when the server refuses to refresh the
  subscription of this device, for example because it now asks for the
  registration code. Before, it only showed an error.

### Security

- `POST <path>/subscribe` and `POST <path>/unsubscribe` only accept
  `application/json` and refuse requests from other websites (`Sec-Fetch-Site`,
  with the `Origin` header as fallback). Before, a website could subscribe a
  foreign device through the browser of a visitor inside the network with an
  HTML form, when Node-RED was 4.1.18 or older or when the editor ran on its
  own `httpAdminRoot`.
- `httpNodeMiddleware` now applies to all routes of the subscribe app. Before,
  only `httpNodeAuth` did.
- The manifest link has `crossorigin="use-credentials"`, so the manifest is
  also loaded behind `httpNodeAuth` or a login proxy.
- The 8 KB body limit also holds when the Node-RED editor API parsed the body
  first (up to 5 MB before). An oversized body is answered with `413` instead
  of a dropped connection.

## 0.1.0 (2026-12-20, not published to npm)

### Added

- `web-push config`: VAPID subject and key pair (private key as credential),
  key generation in the editor, JSON subscription store per config node,
  allowlist of browser push services.
- `web-push subscribe`: self-hosted subscription web app with service worker
  and manifest for desktop browsers, Android and iOS/iPadOS 16.4+ home screen
  apps; subscription events on the output.
- `web-push send`: notifications to all stored subscriptions or
  `msg.subscription`, Declarative Web Push payload, TTL, urgency and topic,
  removal of expired subscriptions, outputs for sent and failed.
