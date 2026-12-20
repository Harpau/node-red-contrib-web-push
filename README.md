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
| Chrome Beta, Dev and Canary | `jmt17.google.com` |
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
   `mailto:admin@example.com` and click **Generate VAPID keys**.
3. Open the `web push subscribe` node and click **Generate** next to
   **Reg. code**, unless only trusted devices can reach Node-RED. Note the
   code and deploy.
4. Open `https://<your-node-red>/web-push/` on each device, enter the
   registration code and tap **Enable notifications**.
5. Click the inject node. Every subscribed device shows the notification.

Read [Securing the subscription page](#securing-the-subscription-page) before
you make the page reachable from the internet.

## Nodes

### web push config

Shared configuration node:

- **Subject**: `mailto:` address or `https:` URL that push services can use to
  contact you. Apple rejects `https://localhost`.
- **Public key / Private key**: VAPID key pair (P-256, base64url). The editor
  generates a pair with **Generate VAPID keys** and asks before it replaces
  keys that are already there. The private key is stored as a Node-RED
  credential. Browsers bind each subscription to the public key, so a new key
  pair invalidates all existing subscriptions. Both keys have to come from the
  same pair: the nodes check that when they start and report
  `invalid config` otherwise, with the reason in the Node-RED log.
- **Max. subscriptions**: limit for the subscription store (default 20). Once
  it is reached, new devices are refused; devices that are already subscribed
  keep working.
- **Endpoints**: by default only the push services listed above are accepted.
  A subscription comes from the browser, so its endpoint is untrusted. The
  allowlist keeps a crafted subscription from making Node-RED send requests to
  other hosts, such as addresses in your own network. Enable the option only
  for other standard push services, for example a self-hosted autopush.

The config node keeps its subscriptions in
`<userDir>/web-push/<config-node-id>.json` (file mode `0600`). If that file
cannot be read as a subscription store, for example because a full disk cut it
off, it is renamed to `<config-node-id>.json.broken-<time>` and the store
starts empty. A warning in the Node-RED log says so, and the devices have to
subscribe again.

### web push subscribe

Serves a small web app on the Node-RED HTTP node server (`httpNodeRoot`) below
the configured **Path** (default `/web-push`):

| Route | Purpose |
| --- | --- |
| `GET <path>/` | Page with the enable/disable button |
| `GET <path>/app.js` | Page script |
| `GET <path>/sw.js` | Service worker that shows notifications |
| `GET <path>/manifest.webmanifest` | Web app manifest (needed on iOS) |
| `GET <path>/icon.svg` | App icon for browser tabs |
| `GET <path>/icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | App icons for home screens, named in the manifest |
| `POST <path>/subscribe` | Stores a subscription |
| `POST <path>/unsubscribe` | Removes a subscription |

**App title** sets the page title and the name that a device suggests when the
page is added to the home screen. The name can still be changed there. Home
screens shorten long names: up to about 12 characters are usually shown in
full. **Language** sets the page texts (English or German). A device name
entered on the page is stored with the subscription and shown in the send
results. It stays when the device opens the page again or when its browser
renews the subscription.

The app has its own icon, a white bell with a golden dot on Node-RED red, for
the home screen and the browser tab. The icon for the iOS home screen is part
of the page itself and needs no request of its own: Safari fetches icons
without a login, so behind `httpNodeAuth` or a login proxy an icon file would
not arrive, and the home screen would show the first letter of the title. A
home screen app that was added with a version before 0.4.0 keeps its icon
until it is removed and added again.

**Reg. code** is an optional registration code of at least 8 characters. When
it is set, a new device has to enter it on the page before it can subscribe.
**New per hour** limits how many new devices may subscribe per hour (default
10, `0` for no limit). Both are described in
[Securing the subscription page](#securing-the-subscription-page).

`POST <path>/subscribe` and `POST <path>/unsubscribe` take a JSON body and
answer with JSON. Refusals carry an `error` text and, where the page shows its
own message, a `reason`:

| Status | Meaning |
| --- | --- |
| `201`, `200` | Subscription stored, or refreshed for a known device |
| `400` | Invalid subscription or invalid JSON |
| `403` | Registration code missing (`code-required`) or wrong (`code-invalid`), or a request from another website |
| `413` | Body larger than 8 KB |
| `415` | Content type is not `application/json` |
| `429` | Too many wrong codes (`code-locked`) or too many new devices (`rate-limited`); `Retry-After` says how long to wait |
| `507` | **Max. subscriptions** reached |

Output messages:

- `msg.topic`: `subscribed`, `updated` or `unsubscribed`
- `msg.payload`: `{ name, endpointHost }`
- `msg.subscription`: the stored subscription (for `subscribed`/`updated`), for
  flows that keep their own list

The node status shows the number of stored subscriptions. `store error` means
that the subscription file could not be read or written. The Node-RED log
names the cause (`subscription store: ...`), and the node works again without
a deploy as soon as the cause is gone.

**Access:** without a registration code, anyone who can open the page can
subscribe. See [Securing the subscription page](#securing-the-subscription-page).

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

The node status shows the result of the last message with its day and time,
for example `sent 2 at 20 Dec 14:32:05` (green),
`sent 1, failed 1 at 20 Dec 14:32:05` (yellow) or `failed 2 at 20 Dec 14:32:05`
(red). The time is written like in the Node-RED log, so the lines that belong
to a failure are easy to find there.

The `error` of a result says where a notification failed:

| `error` | Meaning |
| --- | --- |
| `push service answered HTTP <status>` | The push service refused the message. `404` and `410` mean that the subscription has expired. |
| `push service not reachable (<code>)` | Node-RED could not connect to the push service. The code names the kind, such as `ENOTFOUND` (name not resolved) or `ECONNREFUSED`. |
| `push service timed out` | The push service did not answer within 15 seconds. |
| `push message could not be prepared` | The message could not be encrypted or signed on this machine. Nothing was sent. |
| `web-push library could not be loaded` | The installation of this package is incomplete. Nothing was sent. |
| `subscription ...` | The subscription itself is not valid, for example `subscription key p256dh is invalid`. Nothing was sent. |

Failures on this machine are also written to the Node-RED log with their
cause, for example `1 of 3 notifications failed before sending: ...`. Key
material and endpoints in such a line are replaced by `[redacted]`. If the
subscription file cannot be read, the message goes to output 2 with the error
`subscription store could not be read`, and the log names the cause.

## Notification format

The node sends the [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/)
format (`{"web_push": 8030, "notification": {...}}`) when a click URL is known.
Safari 18.4+ shows these messages without running the service worker. Other
browsers pass the same JSON to the service worker of the subscribe app.

The badge count is sent as `app_badge` in two places: inside `notification`,
where Safari 18.4 to 18.6 read it, and next to it, where Safari 26 and later
read it.

## Securing the subscription page

Every stored subscription receives the notifications that are sent to *All
stored subscriptions*. So decide who may subscribe, above all when Node-RED is
reachable from the internet.

- **Registration code** (subscribe node): new devices have to enter it on the
  page. **Generate** creates a random code; your own code needs at least 8
  characters. Devices that are already subscribed keep working without the
  code, also after you change it. Ten wrong codes pause the registration of
  new devices for up to ten minutes. The node status and a warning in the log
  show that.
- **New per hour** (subscribe node) and **Max. subscriptions** (config node)
  limit how many devices can be added, with or without a code. If you set
  **Max. subscriptions** to the number of your devices, registration is closed
  as soon as they are all subscribed.
- The two `POST` routes only accept `application/json` that the page itself
  sent. Requests that another website makes a visitor's browser send, such as
  HTML forms, are refused. Without this, a website could subscribe a foreign
  device through the browser of somebody inside your network.
- `httpNodeAuth` and `httpNodeMiddleware` from `settings.js` apply to all
  routes of the app. So does a login in front of Node-RED, such as a reverse
  proxy with authentication or Cloudflare Access; the page asks the browser to
  send that login along when it fetches the manifest, and it carries the icon
  for the iOS home screen in itself. Test such a login with an iPhone home
  screen app before you rely on it.
- The page only has to be reachable while a device subscribes. Sending does
  not need it: Node-RED connects to the push services, never the other way
  round. A tap on a notification opens its click URL, so that URL has to be
  reachable for the device.
- Watch the output of the subscribe node. A `subscribed` message for a device
  you do not know means that somebody else registered.
- Start Node-RED with `NODE_ENV=production`. Otherwise its web server answers
  malformed requests with an error page that shows file paths of the server.

## Security

- The VAPID private key is only stored as a Node-RED credential. It never
  appears in messages, status texts, logs or error messages.
- The registration code is stored as a Node-RED credential as well. It is not
  part of exported flows and never appears in messages, status texts or logs.
- Subscription endpoints must use `https` and, by default, a known push service.
- Error messages name only the push service host and HTTP status, not the full
  endpoint URL (which identifies a device).
- Push messages are encrypted end to end (`aes128gcm`).

## Limits

- No delivery confirmation: HTTP 201 means the push service accepted the
  message, not that the device showed it.
- iOS only delivers to home screen web apps, and the user must enable
  notifications from a tap inside the app.
- The app icon belongs to the package. The subscribe node has no setting for
  an icon of your own.
- The subscription store is a JSON file per config node. It is meant for
  households and small teams, not for thousands of users.

## License

MIT
