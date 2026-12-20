# node-red-contrib-web-push

Self-hosted Web Push notifications for Node-RED.

This package sends standard Web Push messages (RFC 8030, RFC 8291, VAPID
RFC 8292) straight from Node-RED to browsers and home screen web apps. You do
not need an account, API key or app from a notification provider. Node-RED
serves the subscription page itself.

## Package

- npm package: `@compeso/node-red-contrib-web-push`
- Node-RED types:
  - `web-push config`
  - `web-push subscribe`
  - `web-push send`
- Palette labels:
  - `web push config`
  - `web push subscribe`
  - `web push send`

## Requirements

- Node.js `>=22.0.0`
- Node-RED `>=4.0.0`
- Node-RED reachable over **HTTPS** from the receiving devices (Web Push does
  not work over plain HTTP, except on `localhost`). A reverse proxy with a
  certificate is enough.

## How delivery works

Web Push has no direct connection from your server to the phone. Each browser
uses the push service of its vendor, and Node-RED sends the message there:

| Browser | Push service |
| --- | --- |
| Chrome, Edge on Android, Samsung Internet, Opera | `fcm.googleapis.com` |
| Firefox | `*.push.services.mozilla.com` |
| Safari on macOS, iOS and iPadOS | `*.push.apple.com` |
| Edge on Windows | `*.notify.windows.com` |

This is part of the browser itself. You do not register with these services,
and they cannot read the content: every message is end-to-end encrypted for
the subscribed browser (RFC 8291). The push service only sees the size, the
time and the target device.

## Supported receivers

- Desktop: Chrome, Edge, Firefox, Safari (macOS 13+)
- Android: Chrome, Firefox, Edge, Samsung Internet
- iPhone and iPad: iOS/iPadOS 16.4 or later, only as a web app on the home
  screen. Open the page in Safari, tap *Share → Add to Home Screen*, open the
  app from the home screen and enable notifications there.

## Installation

```bash
npm install @compeso/node-red-contrib-web-push
```

Restart Node-RED after installation so the new nodes appear in the palette.

## Quick start

1. Import the example flow *notify-all-devices* (Menu → Import → Examples).
2. Open the `web push config` node, enter a subject such as
   `mailto:admin@example.com`, click **Generate VAPID keys** and deploy.
3. Open `https://<your-node-red>/web-push/` on each device and tap
   **Enable notifications**.
4. Click the inject node. Every subscribed device shows the notification.

## Nodes

### web push config

Shared configuration node:

- **Subject**: `mailto:` address or `https:` URL that push services can use to
  contact you. Apple rejects `https://localhost`.
- **Public key / Private key**: VAPID key pair (P-256, base64url). The editor
  generates a pair with **Generate VAPID keys**. The private key is stored as a
  Node-RED credential. Browsers bind each subscription to the public key, so a
  new key pair invalidates all existing subscriptions.
- **Max. subscriptions**: limit for the subscription store (default 1000).
- **Endpoints**: by default only the push services listed above are accepted.
  A subscription comes from the browser, so its endpoint is untrusted. The
  allowlist keeps a crafted subscription from making Node-RED send requests to
  other hosts, such as addresses in your own network. Enable the option only
  for other standard push services, for example a self-hosted autopush.

The config node keeps its subscriptions in
`<userDir>/web-push/<config-node-id>.json` (file mode `0600`).

### web push subscribe

Serves a small web app on the Node-RED HTTP node server (`httpNodeRoot`) below
the configured **Path** (default `/web-push`):

| Route | Purpose |
| --- | --- |
| `GET <path>/` | Page with the enable/disable button |
| `GET <path>/app.js` | Page script |
| `GET <path>/sw.js` | Service worker that shows notifications |
| `GET <path>/manifest.webmanifest` | Web app manifest (needed on iOS) |
| `GET <path>/icon.svg` | App icon |
| `POST <path>/subscribe` | Stores a subscription |
| `POST <path>/unsubscribe` | Removes a subscription |

**App title** sets the page title and the home screen name. **Language** sets
the page texts (English or German). A device name entered on the page is stored
with the subscription and shown in the send results.

Output messages:

- `msg.topic`: `subscribed`, `updated` or `unsubscribed`
- `msg.payload`: `{ name, endpointHost }`
- `msg.subscription`: the stored subscription (for `subscribed`/`updated`), for
  flows that keep their own list

**Access:** anyone who can open the page can subscribe. If Node-RED is reachable
from the internet, protect the path with `httpNodeAuth` or your reverse proxy.

### web push send

Sends one notification for each incoming message. It has one input and two
outputs:

- output 1: at least one push service accepted the notification
- output 2: no push service accepted it, or the input was invalid

**Send to**:

- *All stored subscriptions* of the config node, or
- *msg.subscription*: one PushSubscription object or an array of them.

**Payload**: a string becomes the notification body. An object may contain:

| Key | Meaning |
| --- | --- |
| `title` | Title (default: node setting) |
| `body` | Text |
| `url` | Absolute URL opened on click (default: node setting, then the subscription page) |
| `icon`, `image` | Absolute image URLs |
| `tag` | Replaces an older notification with the same tag |
| `lang`, `dir` | Language and text direction (`auto`, `ltr`, `rtl`) |
| `silent` | No sound or vibration |
| `badge` | Number for the app icon badge, `0` clears it |
| `data` | Any JSON value passed to the service worker |

The encoded notification may be at most 3072 bytes.

**TTL** (seconds, default 86400), **Urgency** (`very-low`, `low`, `normal`,
`high`) and **Topic** (replaces a still queued message with the same topic) are
passed to the push service.

Both outputs carry `msg.webPush`:

- `sent`, `failed`: counts
- `expired`: endpoints the push service reported as gone (HTTP 404/410). With
  *All stored subscriptions* these entries are removed from the store; with
  *msg.subscription* remove them from your own list.
- `results`: one entry per subscription with `endpointHost`, `name`, `ok`,
  `statusCode` and `error`
- `error`: reason when the message goes to output 2

The rest of `msg` passes through unchanged.

## Notification format

The node sends the [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/)
format (`{"web_push": 8030, "notification": {...}}`) when a click URL is known.
Safari 18.4+ shows these messages without running the service worker. Other
browsers pass the same JSON to the service worker of the subscribe app.

## Security

- The VAPID private key is only stored as a Node-RED credential. It never
  appears in messages, status texts, logs or error messages.
- Subscription endpoints must use `https` and, by default, a known push service.
- Error messages name only the push service host and HTTP status, not the full
  endpoint URL (which identifies a device).
- Push messages are encrypted end to end (`aes128gcm`).

## Limits

- No delivery confirmation: HTTP 201 means the push service accepted the
  message, not that the device showed it.
- iOS only delivers to home screen web apps, and the user must enable
  notifications from a tap inside the app.
- The included app icon is an SVG; some home screens show a screenshot instead.
- The subscription store is a JSON file per config node. It is meant for
  households and small teams, not for thousands of users.

## License

MIT
