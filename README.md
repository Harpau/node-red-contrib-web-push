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
  - `web-push devices`
- Palette labels:
  - `web push config`
  - `web push subscribe`
  - `web push send`
  - `web push devices`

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
5. Click the inject node *Washing machine done*. Every subscribed device
   shows the notification.
6. Open the `web push config` node again. Its **Devices** list shows who
   subscribed, and **Send test** sends a test notification to one device.

The example also sends to one device by its name and lists the devices in the
debug sidebar. Its description in the info sidebar says how.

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
  credential. Browsers bind each subscription to the public key, so after a
  new key pair no device gets notifications until it has opened the
  subscription page again, see [New VAPID keys](#new-vapid-keys). Both keys
  have to come from the same pair: the nodes check that when they start and
  report `invalid config` otherwise, with the reason in the Node-RED log.
- **Max. subscriptions**: limit for the subscription store (default 20). Once
  it is reached, new devices are refused; devices that are already subscribed
  keep working. Blocked devices count as well.
- **Endpoints**: by default only the push services listed above are accepted.
  A subscription comes from the browser, so its endpoint is untrusted. The
  allowlist keeps a crafted subscription from making Node-RED send requests to
  other hosts, such as addresses in your own network. Enable the option only
  for other standard push services, for example a self-hosted autopush.

The config node keeps its subscriptions in
`<userDir>/web-push/<config-node-id>.json` (file mode `0600`), together with
what it knows about each device: an id, whether it is blocked, and when
notifications for it were last accepted or refused. A change to the devices is
written at once. Delivery times alone are written at most every 30 seconds and
when the config node closes (deploy or stop of Node-RED), so that frequent
sending does not wear out an SD card.

If that file cannot be read as a subscription store, for example because a
full disk cut it off, it is renamed to `<config-node-id>.json.broken-<time>`
and the store starts empty. A warning in the Node-RED log says so, and the
devices have to subscribe again.

#### Device list

The dialog of a deployed config node lists the devices that subscribed with
it, oldest first. For each device it shows:

- the name the device gave itself on the subscription page,
- the host of its push service,
- when it registered and when it last opened the page,
- when a push service last accepted a notification for it, and
- if the last notifications failed, how many and why, for example
  `push service answered HTTP 403`.

| Button | Effect |
| --- | --- |
| **Rename** | Gives the device another name, or none. The name stays when the device opens the page again. |
| **Send test** | Sends a test notification to this device only and shows the answer of its push service. If the push service reports the subscription as gone, the device is removed. |
| **Block** / **Unblock** | Nothing is sent to a blocked device. It stays in the list, and it cannot lift the block by opening the page or by unsubscribing. The page tells it that it is blocked. |
| **Remove** | Deletes the device. When it opens the page again, it is asked for the registration code, or it subscribes again at once if no code is set. |

What you do in the list takes effect at once. It needs no deploy, and it stays
when you cancel the dialog.

An accepted test notification is not yet a shown one: the push service
delivers it when it reaches the device. A test that cannot be delivered within
five minutes is dropped.

Blocking stops one subscription, not a person. Whoever knows the registration
code can subscribe again as a new device, so change the code as well if
somebody has to stay out.

The list uses two routes of the Node-RED editor, not of the subscription page:

| Route | Permission with `adminAuth` |
| --- | --- |
| `GET <httpAdminRoot>/webpush-admin/<config-node-id>/devices` | `web-push.read` |
| `POST <httpAdminRoot>/webpush-admin/<config-node-id>/devices/<device-id>/<action>`, where the action is `rename`, `block`, `unblock`, `remove` or `test` | `web-push.write` |

Users with the permission `*` may do all of that, users with `read` may only
see the list. Without `adminAuth` everybody who can open the editor can use
the list, as with everything else in the editor. The `POST` route only accepts
`application/json` that the editor itself sent.

Flows reach the same devices with the [web push devices](#web-push-devices)
node.

#### New VAPID keys

After a new key pair was deployed, the push services refuse the old
subscriptions, usually with HTTP 403. After the next notification the device
list shows `push service answered HTTP 403` for each device. A device repairs
that by itself the next time it opens the subscription page: the page notices
that its subscription belongs to another key, subscribes again and takes over
its entry. The device keeps its name and needs no registration code. If the
browser wants a tap for that, the page asks for one. Until a device has opened
the page, it gets nothing.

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
entered on the page is stored with the subscription and shown in the device
list and in the send results. It stays when the device opens the page again or
when its browser renews the subscription, and it can be changed in the device
list of the config node.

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
| `403` | Registration code missing (`code-required`) or wrong (`code-invalid`), the device is blocked (`blocked`), or a request from another website |
| `413` | Body larger than 8 KB |
| `415` | Content type is not `application/json` |
| `429` | Too many wrong codes (`code-locked`) or too many new devices (`rate-limited`); `Retry-After` says how long to wait |
| `507` | **Max. subscriptions** reached |

Output messages:

- `msg.topic`: `subscribed` (new device), `updated` (a known device opened the
  page or renewed its subscription) or `unsubscribed`
- `msg.payload`: `{ name, endpointHost, id }`. The `id` names the device to
  the `web push send` and `web push devices` nodes. It stays the same when the
  device renews its subscription.
- `msg.subscription`: the subscription as it is stored, or as it was stored
  before `unsubscribed`, for flows that keep their own list
- `msg.replaces`: only for `updated`, when the device came with a new
  subscription: the endpoint of the subscription that this one replaces

A blocked device causes no message, whatever it does on the page. What the
device list or the `web push devices` node does to a device causes no message
either.

The node status shows how many devices are subscribed, how many are blocked
and whether a registration code is required, for example
`3 subscribed, 1 blocked, code required`. `store error` means that the
subscription file could not be read or written. The Node-RED log names the
cause (`subscription store: ...`), and the node works again without a deploy
as soon as the cause is gone.

**Access:** without a registration code, anyone who can open the page can
subscribe. See [Securing the subscription page](#securing-the-subscription-page).

### web push send

Sends one notification for each incoming message. It has one input and two
outputs:

- output 1: at least one push service accepted the notification
- output 2: no push service accepted it, or the input was invalid

**Send to**:

- *All devices*: every device of the config node that is not blocked.
- *Devices by name*: only the devices named in the **Devices** field of the
  node or in `msg.devices`.
- *msg.subscription*: one PushSubscription object or an array of them, for
  flows that keep their own list.

**Devices** and `msg.devices` hold device names or device ids:

- The node field and a string hold them separated by commas:
  `Kitchen tablet, Phone`.
- `msg.devices` may also be an array with one name or id per item. Use that
  for a name that contains a comma. Devices as the `web push devices` node
  lists them and the `msg.payload` of a `web push subscribe` message work as
  items too. One such device alone needs no array: with
  `msg.devices = msg.payload` behind the subscribe node, a notification goes
  to the device that just subscribed.
- Names are compared without regard to upper and lower case. Several devices
  may share a name, and all of them get the notification. That makes a shared
  name a simple group.
- A text in the form of a device id (16 hexadecimal digits in lower case) is
  always taken as an id, never as a name. The `web push devices` node and the
  messages of the `web push subscribe` node show the ids.
- `msg.devices` takes the place of the node field for that message. An empty
  value is an error and never means all devices, so a variable that turned
  out empty cannot reach everybody.
- `msg.devices` is only used with *Devices by name*. The other two settings
  ignore it.

Blocked devices get nothing and do not appear in the results.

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
passed to the push service. `msg.pushOptions` sets them for one message:

```json
{ "ttl": 300, "urgency": "high", "topic": "door" }
```

A key that is left out keeps the node setting. An empty `topic` sends the
message without a topic. Any other key is an error, so that a misspelled one
does not go unnoticed.

Both outputs carry `msg.webPush`:

- `sent`, `failed`: counts
- `expired`: endpoints the push service reported as gone (HTTP 404/410). With
  *All devices* and *Devices by name* these devices are removed from the
  store; with *msg.subscription* remove them from your own list.
- `results`: one entry per subscription with `endpointHost`, `name`, `id` (for
  stored devices), `ok`, `statusCode` and `error`
- `unknown`: only with *Devices by name*: the names and ids that matched no
  device
- `error`: reason when the message goes to output 2, for example
  `no device matches`, `all matching devices are blocked` or
  `msg.devices names no device`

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

For stored devices the node also notes when a push service last accepted a
notification and how many failed since then. The device list of the config
node and the `web push devices` node show that.

### web push devices

Gives flows the devices of a config node: it lists them, or removes, blocks
and unblocks them. It has one input and one output.

**Action**: *List the devices*, *Remove*, *Block* or *Unblock the devices in
msg.devices*, or *Set by msg.action* with `list`, `remove`, `block` or
`unblock` in `msg.action`.

For every action but `list`, `msg.devices` names the devices in the same way
as for the send node: names or ids in a string, separated by commas, an array
with one name, id or device per item, or one device alone. A name selects
every device that has it. A missing or empty `msg.devices` is an error and
never means all devices.

Output:

- `msg.payload`: an array of devices, oldest first: all of them for `list`,
  otherwise the ones that were removed, blocked or unblocked
- `msg.webPush`: `{ action }`, and for every action but `list` also `unknown`:
  the names and ids that matched no device

A device looks like this:

```json
{
  "id": "3f9c2a7b61d04e58",
  "name": "Kitchen tablet",
  "endpointHost": "fcm.googleapis.com",
  "blocked": false,
  "createdAt": "2026-11-02T08:15:00.000Z",
  "updatedAt": "2026-12-19T18:40:00.000Z",
  "lastSuccessAt": "2026-12-20T07:00:00.000Z",
  "failures": 0
}
```

| Key | Meaning |
| --- | --- |
| `id` | Names the device as long as it is in the store, also after its browser renewed the subscription |
| `name` | The name of the device; missing if it has none |
| `endpointHost` | Host of its push service |
| `blocked` | `true` if nothing is sent to it |
| `createdAt` | When it registered |
| `updatedAt` | When it last opened the subscription page or renewed its subscription |
| `lastSuccessAt` | When a push service last accepted a notification for it; missing until then |
| `failures` | How many notifications in a row failed since then |
| `lastFailureAt`, `lastError` | Only while `failures` is above 0: time and reason of the last failure |

Times are ISO 8601 strings in UTC. A device never carries its keys or its
endpoint.

A function node between two of these nodes can tidy up, for example remove the
devices whose last five notifications all failed:

```javascript
msg.devices = msg.payload.filter((device) => device.failures >= 5);
return msg.devices.length > 0 ? msg : null;
```

After new VAPID keys every device fails until it has opened the subscription
page again. Such a flow would remove them all, and with a registration code
they would have to enter it again.

Invalid input and a subscription file that cannot be read or written raise an
error that a Catch node can handle; the message is not passed on. The node
status shows the result of the last message with its day and time, for example
`3 devices at 20 Dec 14:32:05` or `removed 1 at 20 Dec 14:32:05`.

## Notification format

The node sends the [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/)
format (`{"web_push": 8030, "notification": {...}}`) when a click URL is known.
Safari 18.4+ shows these messages without running the service worker. Other
browsers pass the same JSON to the service worker of the subscribe app.

The badge count is sent as `app_badge` in two places: inside `notification`,
where Safari 18.4 to 18.6 read it, and next to it, where Safari 26 and later
read it.

## Securing the subscription page

Every subscribed device receives the notifications that are sent to *All
devices*. So decide who may subscribe, above all when Node-RED is reachable
from the internet.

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
- Watch the output of the subscribe node and the device list of the config
  node. A device you do not know means that somebody else registered. Remove
  or block it there, and change the registration code: blocking stops one
  subscription, and whoever knows the code can subscribe again as a new
  device.
- A device chooses its own name. *Devices by name* is a convenience, not an
  access control: whoever may subscribe can give a device any name, also one
  that another device already has. A device id cannot be chosen by a device.
  For notifications that only certain people may see, send to ids, or use a
  config node of its own with its own subscription page and registration
  code.
- The device list is part of the Node-RED editor and is protected like the
  editor, with `adminAuth`. Its routes start with `webpush-admin`, not with
  the path of the subscription page, so a proxy rule that opens the
  subscription page does not open them. If the editor is reachable from the
  internet, protect it.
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
- The device list of the editor and the `web push devices` node never contain
  keys or endpoints. Device names are shown as text, never as HTML.
- Push messages are encrypted end to end (`aes128gcm`).

## Limits

- No delivery confirmation: HTTP 201 means the push service accepted the
  message, not that the device showed it.
- iOS only delivers to home screen web apps, and the user must enable
  notifications from a tap inside the app.
- The app icon belongs to the package. The subscribe node has no setting for
  an icon of your own.
- There are no groups of their own. Name several devices in **Devices** or
  `msg.devices`, or give the devices of a group the same name.
- The subscription store is a JSON file per config node. It is meant for
  households and small teams, not for thousands of users.

## License

MIT
