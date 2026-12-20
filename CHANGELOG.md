# Changelog

## 0.2.0 (unreleased)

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
