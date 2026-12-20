# Changelog

## 0.1.0 (unreleased)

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
