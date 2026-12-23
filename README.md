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

In the Node-RED editor: open *Menu → Manage palette → Install*, search for
`@compeso/node-red-contrib-web-push` and click **install**. The nodes appear
in the palette at once.

Or on the command line, in the user directory of Node-RED (usually
`~/.node-red`):

```bash
npm install @compeso/node-red-contrib-web-push
```

Restart Node-RED afterwards so that the new nodes appear in the palette.

## Quick start

1. Import the example flow *notify-all-devices* (Menu → Import → Examples).
2. Open the `web push config` node, enter your own contact as **Subject**
   (`mailto:` followed by your mail address) and click **Generate VAPID
   keys**.
3. Open the `web push subscribe` node and click **Generate** next to
   **Reg. code**, unless only trusted devices can reach Node-RED. Note the
   code. Enter the address under which devices reach Node-RED as **Address**,
   such as `https://nodered.example.com`; an editor that runs over HTTPS
   knows it already. The row **Page** then shows the address of the page as a
   link and as a QR code. Deploy.
4. Open that address on each device, or scan the QR code with its camera.
   Enter the registration code and tap **Enable notifications**. **Send test
   notification** on the page shows at once whether notifications arrive.
5. Click the inject node *Washing machine done*. Every subscribed device
   shows the notification.
6. Open the `web push config` node again. Its **Devices** list shows who
   subscribed, and **Send test** sends a test notification to one device.

The example also sends to one device by its name and lists the devices in the
debug sidebar. Its description in the info sidebar says how.

Read [Securing the subscription page](#securing-the-subscription-page) before
you make the page reachable from the internet.

## Languages

The dialogs and the help texts of the nodes come in English and German. The
editor uses the language of the browser, or the one chosen under *User
Settings → View → Language*. This README uses the English labels. The German
editor shows these instead:

| English | German |
| --- | --- |
| Public key, Private key | Öffentlicher Schlüssel, Privater Schlüssel |
| Generate VAPID keys | VAPID-Schlüssel erzeugen |
| Max. subscriptions | Max. Geräte |
| History | Verlauf |
| Push services | Push-Dienste |
| Devices | Geräte |
| Rename, Send test, Block, Unblock, Remove | Umbenennen, Test senden, Sperren, Entsperren, Entfernen |
| Path, Address, Page, App title, Language | Pfad, Adresse, Seite, App-Titel, Sprache |
| Automatic (language of the browser) | Automatisch (Sprache des Browsers) |
| Reg. code, Generate | Code, Erzeugen |
| New per hour | Neue pro Stunde |
| Send to, All devices, Devices by name | Senden an, Alle Geräte, Geräte per Name |
| Title, Click URL, Icon URL | Titel, Klick-URL, Icon-URL |
| Tap opens, List of messages | Antippen öffnet, Nachrichtenliste |
| Action | Aktion |
| List the devices, Set by msg.action | Geräte auflisten, Durch msg.action festgelegt |
| Remove the devices in msg.devices | Geräte aus msg.devices entfernen |
| Block the devices in msg.devices | Geräte aus msg.devices sperren |
| Unblock the devices in msg.devices | Geräte aus msg.devices entsperren |

Subject, Tag, TTL, Urgency and Topic keep their names, and so do the nodes.
Status texts, `msg.webPush`, error texts and log lines are English in every
language, so that a flow can rely on them. So is the test notification of the
device list.

The subscription page has a setting of its own: **Language** in the subscribe
node. By default each device gets the language that its browser asks for,
German or English, and the test notification that a device starts on the page
comes in that language.

## Nodes

### web push config

Shared configuration node:

- **Subject**: your own `mailto:` address or an `https:` URL of yours. It is
  sent along with every notification, so that a push service can contact the
  sender. Apple rejects `https://localhost`.
- **Public key / Private key**: VAPID key pair (P-256, base64url). The editor
  generates a pair with **Generate VAPID keys** and asks before it replaces
  keys that are already there. The private key is stored as a Node-RED
  credential, and the editor does not show it again. Keys that exist already
  can be pasted into the two fields instead, see
  [Backup and moving](#backup-and-moving). Browsers bind each subscription to
  the public key, so after a new key pair no device gets notifications until
  it has opened the subscription page again, see
  [New VAPID keys](#new-vapid-keys). Both keys have to come from the same
  pair: the nodes check that when they start and report `invalid config`
  otherwise, with the reason in the Node-RED log.
- **Max. subscriptions**: limit for the subscription store (default 20). Once
  it is reached, new devices are refused; devices that are already subscribed
  keep working. Blocked devices count as well.
- **History**: how many messages are kept for each device, from 0 to 100
  (default 20). The subscription page shows them to the device, see
  [Message list](#message-list). With `0` the page has no list, and the
  messages kept so far are deleted with the deploy.
- **Click URL** (optional): where a message leads when neither
  `msg.payload.url` nor the send node names a target. An address, or a path
  such as `/dashboard`. A path belongs to the host name under which the device
  opened the subscription page, so one setting fits every device. It is used
  as it stands: `httpNodeRoot` is not put in front of it. A tap on the
  notification opens the [message list](#message-list) first, and a tap on the
  message there leads to the click URL. With **Tap opens** set to *Click URL*
  in the send node, or without a list (**History** `0`), the notification opens
  the click URL directly, or the subscription page if there is none.
- **Push services** (optional): push services that are allowed next to the
  ones [listed above](#how-delivery-works), as host names separated by commas.
  Only needed for a push service of your own, for example a self-hosted
  autopush. A name allows exactly this host, not its subdomains, and a port
  other than 443 belongs to it: `push.example.com:8443`. Every other host
  stays blocked. A subscription comes from the browser, so its endpoint is
  untrusted, and Node-RED sends every notification for that device to this
  address. The list keeps a crafted subscription from making Node-RED send
  requests to other hosts, such as addresses in your own network.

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

The messages that **History** keeps lie next to it in
`<config-node-id>.messages.json` (file mode `0600` as well): title, text,
click URL and time, not encrypted. A message to several devices is stored
once. The file is written at most every 30 seconds and when the config node
closes. If it cannot be read or written, the log says so, and sending goes on.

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
| **Rename** | Gives the device another name, or none. The name stays when the device opens the page again. The page shows it to the device, which can change it there as well. A device without a name is asked for one the next time it opens the page. |
| **Send test** | Sends a test notification to this device only, without further attempts, and shows the answer of its push service. If the push service reports the subscription as gone, the device is removed. |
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

Serves a small web app on the Node-RED HTTP node server below the configured
**Path** (default `/web-push`). Its address is the address of Node-RED,
followed by `httpNodeRoot` from `settings.js`, the path and a `/`:
`https://nodered.example.com/web-push/`, or
`https://nodered.example.com/api/web-push/` with `httpNodeRoot: "/api"`. A
path consists of letters, digits, `-` and `_`, in one or more parts separated
by `/`. Choose it before devices subscribe: a device that subscribed under
another path keeps its subscription, but its home screen app and the taps on
its notifications lead to the old address.

Every subscribe node needs a path of its own. The dialog says when another
subscribe node or an HTTP In node uses the same one. The Node-RED editor
answers some paths itself, such as `/flows`, `/settings` and `/nodes`. They are
taken as long as `httpAdminRoot` and `httpNodeRoot` are the same, as they are
by default. If somebody else answers first, the page cannot be used: the node
then shows `path already in use`, and the Node-RED log names who it is.

The row **Page** of the dialog shows the address of the page as a link and as
a QR code for the camera of a phone or tablet. For that the dialog has to know
the address of Node-RED: enter it as **Address**, beginning with `https://`
and including a path that a proxy puts in front of Node-RED, such as
`https://example.com/nodered`. An editor that was itself loaded over HTTPS
uses its own address while the field is empty. Without either, the row shows
the address with a placeholder for the host. **Address** changes nothing about
where the page is served, and the QR code holds the address and nothing else:
a registration code still has to reach the people by other means.

The routes below the path:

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
| `POST <path>/messages` | The last messages of the device that asks |
| `POST <path>/delete-message` | Deletes a message from the list of the device that asks |
| `POST <path>/rename` | Changes the name of the device that asks |
| `POST <path>/test` | Sends a test notification to the device that asks |

**App title** sets the page title and the name that a device suggests when the
page is added to the home screen. The name can still be changed there. Home
screens shorten long names: up to about 12 characters are usually shown in
full.

**Language** sets the page texts. *Automatic (language of the browser)*, the
default for new nodes, gives each device the language its browser asks for:
German where the browser prefers German to English, English for every other
browser. The two other choices set one language for all devices. A node from a
flow of an older version keeps the language it had.

The page says what it is for and follows the light or dark colour scheme of
the device.

A new device has to enter a **device name** before it can enable
notifications. On Android, Chrome, Edge and Samsung Internet tell the model of
the device, and the page offers it as the name: `Pixel 7`, for example, or a
code such as `SM-S911B` on many Samsung devices. iPhone, iPad, Firefox and
computers tell no model, so the field is empty there and shows an example. The
name is stored with the subscription and shown in the device list and in the
send results. It stays when the device opens the page again or when its
browser renews the subscription. A subscribed device sees the name under which
it is listed, also one that the device list of the config node gave it, and
can change it on the page. A device without a name, for example one that
subscribed before version 0.9.0, keeps getting notifications, and the page
asks it for a name.

#### Message list

A notification is easily gone from the screen before it was read. So the page
shows a subscribed device its last messages as soon as it is opened, for
example from the home screen, and what the device can set is folded away below
them under **Settings**. Messages that came since the device last looked stand
at the top and are marked. While the page is open, it asks for new messages
every 15 seconds.

A tap on a notification opens this list, and a tap on a message in the list
opens its click URL. With **Tap opens** set to *Click URL* in the send node, the
notification opens the click URL itself.

In the app on the home screen, a page on the same server as the subscription
page, such as `/dashboard`, opens inside the app when its message is tapped in
the list, without the bars of a browser. The line above it leads back to the messages, and so does
the back gesture or key of the device. **Open in browser** in that line opens the
page on its own. An address on another server always opens on its own, and so
does a page that does not let itself be shown inside another one: with the header
`X-Frame-Options: DENY`, or a `Content-Security-Policy` whose `frame-ancestors`
leave out the own server.

- The list holds what the push service of the device has accepted, test
  notifications included, whether the device showed it or not. A message that
  waited for a phone until its TTL was over is therefore in the list too.
- Every message is in the list, also one that took the place of an older one
  on the screen because of its `tag`.
- The list comes from Node-RED, so Node-RED has to be reachable when the page
  is opened. On the device only the ids of the messages it has seen are kept.
- A swipe to the left on a message shows a **Delete** button. A swipe over more
  than half of the message deletes it at once. On a computer the **×** of the
  message shows the button, and a tap or click anywhere else keeps the message.
  A deleted message does not come back. Other devices that got the same message
  keep it, and a notification that is still on the screen of the device stays
  there.
- The icon of the app shows how many messages are unread, on iPhone and iPad
  also while the app is closed. All messages are read once the list was open.
  Chrome and Edge show the number at the icon of an installed app on Windows and
  macOS. Android has no number for web apps and marks the icon itself while a
  notification is open. A flow can set a number of its own with `badge`, which
  the list then leaves alone. A message whose notification opened the click URL
  at once stays unread until the list is opened.
- A device that is removed, unsubscribes or renews its subscription starts
  with an empty list.
- **History** in the config node sets how many messages there are; `0`
  switches the list off.

#### Leaving and testing

Unsubscribing on the open page takes effect on the device at once, also when
Node-RED cannot be reached at that moment, for example because a tunnel is
switched off. The page then tells Node-RED when it is opened again. Until then
the device stays in the list. A notification that is sent to it in the
meantime fails, and the device is removed.

**Send test notification** on the page of a subscribed device sends a
notification to that device alone, so that it shows at once whether
notifications arrive. Its title is the **App title**, its text the word for a
test in the language of the page and the time of day, and it is dropped if the
device cannot be reached within five minutes. One device may ask for five
tests and ten new names within five minutes; after that the page asks to wait.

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

The six `POST` routes take a JSON body and answer with JSON. `messages`,
`delete-message`, `rename` and `test` name the device by the `endpoint` of its
subscription, which only the device itself and its push service know.
`messages` and `delete-message` also need the `auth` secret of the
subscription, which the push service does not know. `messages` answers with
`{ "ok": true, "messages": [{ id, at, title, body, url }], "badge": 0 }`,
newest first, and from then on these messages count as read. `badge` is the
number that the icon of the app should have now; it is left out where a flow
has set one. With another secret the list is empty and nothing counts as read. `delete-message` takes the `id` of a
message and answers with `{ "ok": true }`, also when the device does not have
that message. `subscribe` and `rename`
answer with `{ "ok": true, "name": "..." }`, the name under which the device is
listed; `name` is left out for a device without one. It is the page that asks
for a name: the routes also accept a device without one, so that a browser can
renew its subscription on its own. Refusals carry an `error` text
and, where the page shows its own message, a `reason`:

| Status | Meaning |
| --- | --- |
| `201`, `200` | Subscription stored, or refreshed for a known device; name stored; test accepted by the push service |
| `400` | Invalid subscription, invalid JSON, no `endpoint`, or no `id` for `delete-message`; a push service that is not allowed (`unknown-push-service`) |
| `403` | Registration code missing (`code-required`) or wrong (`code-invalid`), the device is blocked (`blocked`), or a request from another website |
| `404` | `messages`, `delete-message`, `rename`, `test`: the server does not know the device (`not-registered`). The page then registers it again the way a visit does; after `delete-message` it only says that the message could not be deleted. |
| `410` | `test`: the push service has given the subscription up (`expired`). The device was removed and can subscribe again. |
| `413` | Body larger than 8 KB |
| `415` | Content type is not `application/json` |
| `429` | Too many wrong codes (`code-locked`), too many new devices (`rate-limited`), or more tests or new names of one device than allowed (`too-many-requests`); `Retry-After` says how long to wait |
| `502` | `test`: the push service did not accept the notification; `error` says why |
| `507` | **Max. subscriptions** reached |

Output messages:

- `msg.topic`: `subscribed` (new device), `updated` (a known device opened the
  page, renewed its subscription or changed its name) or `unsubscribed` (a
  device switched its notifications off, or a test from the page found that
  the push service has given its subscription up)
- `msg.payload`: `{ name, endpointHost, id }`. The `id` names the device to
  the `web push send` and `web push devices` nodes. It stays the same when the
  device renews its subscription.
- `msg.subscription`: the subscription as it is stored, or as it was stored
  before `unsubscribed`, for flows that keep their own list
- `msg.replaces`: only for `updated`, when the device came with a new
  subscription: the endpoint of the subscription that this one replaces

`updated` comes often: a subscribed device confirms its subscription every
time it opens the page, and each time the node sends `updated`, also when
nothing changed. A flow that only cares about new devices lets only messages
with the topic `subscribed` pass, for example with a Switch node.

A blocked device causes no message, whatever it does on the page. What the
device list or the `web push devices` node does to a device causes no message
either.

The node status:

| Status | Meaning |
| --- | --- |
| `3 subscribed, 1 blocked, code required` (green) | How many devices are subscribed and how many are blocked. `code required` says that new devices need the registration code. |
| `registration paused: wrong codes` (yellow) | After ten wrong codes new devices cannot register for up to ten minutes. Subscribed devices are not affected. |
| `missing config`, `invalid config`, `invalid path`, `registration code too short` (red) | The page is not served and answers `404` until the setting is corrected and deployed. With `invalid config` the Node-RED log names what is wrong with the subject or the keys. |
| `path already in use` (red) | Another node or the Node-RED editor answers requests for this path first, so devices cannot use the page. The Node-RED log names who it is. Choose another **Path**. |
| `store error` (red) | The subscription file could not be read or written. The Node-RED log names the cause (`subscription store: ...`), and the node works again without a deploy as soon as the cause is gone. |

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

**Payload**: a string, a number or a boolean becomes the notification body. An
object may contain:

| Key | Meaning |
| --- | --- |
| `title` | Title (default: node setting) |
| `body` | Text |
| `url` | Absolute URL or path opened on click (default: node setting, then the config node, then the subscription page). An empty text opens the subscription page. |
| `tapOpens` | What a tap on the notification opens: `"list"` for the [message list](#message-list), `"url"` for the click URL (default: node setting) |
| `icon`, `image` | Absolute image URLs |
| `tag` | Replaces an older notification with the same tag |
| `lang`, `dir` | Language and text direction (`auto`, `ltr`, `rtl`) |
| `silent` | No sound or vibration |
| `badge` | Number for the app icon badge, `0` clears it (default: how many messages of the [message list](#message-list) are unread) |
| `data` | Any JSON value passed to the service worker |

The encoded notification may be at most 3072 bytes.

**Title**, **Click URL** and **Icon URL** of the node apply where the payload
sets no `title`, `url` or `icon`. Each of the three fields holds a text, or
the name of a place that is read for every message. The menu at the left of
the field chooses the kind:

| Kind | Example | What the node uses |
| --- | --- | --- |
| Text | `Washing machine` | The text itself |
| `msg.` | `heading` | `msg.heading` of the incoming message |
| `flow.`, `global.` | `dashboardUrl` | The value `dashboardUrl` of the flow or the global context |
| `$` (environment variable) | `PUSH_ICON` | The variable `PUSH_ICON` of the flow, the group, the subflow or the system |

A place that holds nothing counts as an empty field: the notification has no
icon, the **Click URL** of the config node applies, and without a title
nothing is sent (`notification title is missing`). A node from a flow of an
older version holds texts, as before.

A click URL is an address or, wherever it comes from, a path such as
`/dashboard`. A path belongs to the host name under which the device opened
the subscription page. The addresses of pictures have to be absolute.

**Tap opens** says what a tap on the notification opens:

- *List of messages* (default): the [message list](#message-list), where the
  message leads to its click URL. The device has to be able to reach the
  subscription page.
- *Click URL*: the click URL at once. Use this where the device reaches the
  target but not the subscription page, or where a login stands in front of the
  page. On the home screen of an iPhone the target then has the bars of a
  browser, and no line leads back to the list. The message is in the list all
  the same.

`msg.payload.tapOpens` sets this for one message, with `"list"` or `"url"`; any
other value is an error. Without a list (**History** `0`) a tap always opens the
click URL, and without a click URL in the message, in the node and in the config
node it always opens the subscription page.

Not every device shows everything. Chrome, Edge and Firefox show title, text
and `icon`; Chrome and Edge show `image` as well. iPhone, iPad and Safari on
the Mac show title and text with the icon of the app: they ignore `icon` and
`image`, and a `tag` does not replace an older notification there. `badge`
sets the number at the icon of a home screen app, as on iPhone and iPad.

Three settings tell the push service how to deliver:

| Setting | Meaning |
| --- | --- |
| **TTL** | Time to live: how many seconds the push service keeps the message for a device that it cannot reach, such as a phone that is switched off. After that the message is dropped. `0` delivers at once or not at all. Default 86400 (one day), at most 2419200 (28 days). |
| **Urgency** | How urgent the message is for a device that saves energy. `very-low` may wait until the device charges and is on Wi-Fi, `low` until it does one of the two, `normal` is delivered without either, and `high` also when the battery is low. Push services and devices decide how far they follow this. |
| **Topic** | A label for messages that replace each other while they wait at the push service: a device that was offline gets only the latest message with this topic. Up to 32 letters, digits, `-` and `_`. |

**Tag** and **Topic** both replace something, at different places. Topic works
before delivery, at the push service: of several waiting messages only the
last one arrives. Tag works after delivery, on the device: a notification
takes the place of an older one on the screen. Both can be used together.

`msg.pushOptions` sets TTL, urgency and topic for one message:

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
  stored devices), `ok`, `statusCode`, `attempts` (if it took more than one)
  and, after a failure, `error` and `expired` (`true` if the push service
  reported the subscription as gone)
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
to a failure are easy to find there. While devices wait for another attempt,
the status shows their number, for example `retrying 2` (blue).

The `error` of a result says where a notification failed:

| `error` | Meaning |
| --- | --- |
| `push service answered HTTP <status>` | The push service refused the message. `404` and `410` mean that the subscription has expired; for the other answers see [Troubleshooting](#troubleshooting). |
| `push service not reachable (<code>)` | Node-RED could not connect to the push service. The code names the kind, such as `ENOTFOUND` (name not resolved) or `ECONNREFUSED`. |
| `push service timed out` | The push service did not answer within 15 seconds. |
| `replaced by a newer message` | While this notification waited for another attempt, a newer one with the same tag or topic got through. The older one was then given up. |
| `push message could not be prepared` | The message could not be encrypted or signed on this machine. Nothing was sent. |
| `web-push library could not be loaded` | The installation of this package is incomplete. Nothing was sent. |
| `subscription ...` | The subscription itself is not valid, for example `subscription key p256dh is invalid`. Nothing was sent. |

**Further attempts.** What fails for a passing reason is tried again up to two
times, about 10 and 45 seconds after the first attempt:

- the push service is overloaded (`429`) or has an error of its own (`5xx`),
- the network has no way to the push service, or the push service does not
  answer in time.

Everything else would fail again and is reported at once. Only the devices
concerned get another attempt, and only if they are still subscribed and not
blocked. If a push service asks for a pause (`Retry-After`), the node keeps to
it, and gives up when the pause ends too late. The message leaves the node
after the last attempt, so in such a case a flow learns the outcome up to
about a minute later. The TTL counts from the first attempt, and a message
with a TTL of `0` is not repeated. A deploy ends the waiting.

A repeated notification can arrive after a newer one, and it arrives twice if
only the answer of the push service got lost. Where only the latest state
counts, give the messages a **Tag** or a **Topic**: an older message is not
repeated once a newer one with the same tag or topic got through to the
device's push service. That also holds between several send nodes of the same
config node, such as one for the alarm and one for the all-clear.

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

**Action**: *List the devices*, *Remove the devices in msg.devices*, *Block the
devices in msg.devices*, *Unblock the devices in msg.devices*, or *Set by
msg.action* with `list`, `remove`, `block` or `unblock` in `msg.action`.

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
| `endpointHost` | Host of its push service, with the port unless that is 443 |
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
Safari 18.4+ shows these messages without running the service worker, which is
why the [message list](#message-list) comes from Node-RED and not from the
device. Other browsers pass the same JSON to the service worker of the
subscribe app.

The badge count is sent as `app_badge` in two places: inside `notification`,
where Safari 18.4 to 18.6 read it, and next to it, where Safari 26 and later
read it. It is part of every message to a stored device, because on an iPhone
nothing else can set the number while the app is closed. A message from a flow
can bring its own number, and with **History** at `0` only such a number is sent.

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
- The `POST` routes only accept `application/json` that the page itself
  sent. Requests that another website makes a visitor's browser send, such as
  HTML forms, are refused. Without this, a website could subscribe a foreign
  device through the browser of somebody inside your network.
- A device can only rename and test itself. Both requests name the device by
  the endpoint of its subscription, which only the device and its push
  service know, and one device gets five tests and ten new names within five
  minutes. A blocked device gets neither.
- A device can only read its own messages. For that it has to bring the secret
  that its messages are encrypted with, which its push service does not know.
  Whoever holds the unlocked device can read them, as with the notifications
  themselves.
- The link and the QR code in the dialog of the subscribe node hold the
  address of the page and nothing else. The registration code is never part
  of them and has to be passed on separately.
- `httpNodeAuth` and `httpNodeMiddleware` from `settings.js` apply to all
  routes of the app. So does a login in front of Node-RED, such as a reverse
  proxy with authentication or Cloudflare Access; the page asks the browser to
  send that login along when it fetches the manifest, and it carries the icon
  for the iOS home screen in itself. Test such a login with an iPhone home
  screen app before you rely on it.
- The page only has to be reachable while a device subscribes or looks at its
  messages, which is also where a tap on a notification leads unless **Tap
  opens** in the send node is set to *Click URL*. Sending does not need it:
  Node-RED connects to the push services, never the other way round. A
  message leads to its click URL, so that URL has to be reachable for the device
  as well. A path such as `/dashboard` leads to the host name of the page:
  publish that path only behind a login.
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

## Behind a reverse proxy or a tunnel

Devices need the subscription page over HTTPS. Node-RED itself can stay on
plain HTTP when a reverse proxy or a tunnel in front of it provides HTTPS.

- **Publish only the page.** That is the path of the subscribe node and
  everything below it, by default `/web-push/`. The editor and the device list
  (`/webpush-admin/...`) are not needed from outside. With the default
  settings they share the port with the page, so a rule for the whole host
  would publish the editor as well.
- **Keep the path.** Serve the page under the path that the subscribe node
  has. The page stores its own address with each subscription, as the address
  that a tap on a notification opens.
- **Pass the host name on.** The `POST` routes only accept requests from
  the page itself. Current browsers say so in a header of their own
  (`Sec-Fetch-Site`). For older ones the package compares the `Origin` header
  with `Host`, `X-Forwarded-Host` and `Forwarded`, so one of these has to
  carry the host name that the device used.
- **Only while devices subscribe.** Delivery goes from Node-RED to the push
  services and never comes in from outside, so the rule can be switched off
  once all devices are subscribed. A device needs the page again to subscribe
  anew, for example after new VAPID keys. And a tap on a notification opens
  the page with the list of messages. To do without it, set **Tap opens** in the
  send node to *Click URL* and name a target that the device can reach in
  **Click URL** or `msg.payload.url`: a tap then opens that target directly. Test
  notifications still open the page. A path such as
  `/dashboard` needs a rule of its own, next to the one for the page.

nginx, with the page as the only published path:

```nginx
server {
    listen 443 ssl;
    server_name push.example.com;
    ssl_certificate     /etc/ssl/push.example.com.crt;
    ssl_certificate_key /etc/ssl/push.example.com.key;

    location /web-push/ {
        proxy_pass http://127.0.0.1:1880;
        proxy_set_header Host $host;
    }
}
```

Cloudflare Tunnel (`cloudflared`), in its configuration file:

```yaml
ingress:
  - hostname: push.example.com
    path: '^/web-push(/|$)'
    service: http://localhost:1880
  - service: http_status:404
```

`path` is a regular expression. Without it the rule would publish everything
on that port, the editor included. A tunnel passes the path on as it is, so
the public path is always the one of the subscribe node.

A login in front of the page works as well: `httpNodeAuth`, a proxy that asks
for a password or a service such as Cloudflare Access. See
[Securing the subscription page](#securing-the-subscription-page) for what to
test first.

## Backup and moving

Devices stay subscribed as long as three things stay together:

| What | Where |
| --- | --- |
| Public key and the settings of the nodes | Flow file, usually `flows.json` |
| Private key and registration code | Credentials file, usually `flows_cred.json`. It is encrypted with `credentialSecret` from `settings.js` or, without that setting, with a key in `.config.runtime.json`. |
| Devices | `<userDir>/web-push/<config-node-id>.json` |

The last messages of the devices are in `<config-node-id>.messages.json` next
to it. Without that file the lists on the devices start empty, and nothing
else is missing.

- **Backup**: a copy of the Node-RED user directory (usually `~/.node-red`)
  holds all of it, `settings.js` and `.config.runtime.json` included. The
  credentials file and the file with the devices are what it takes to send
  notifications to your devices, so keep the copy as safe as the original.
- **Moving to another machine**: copy the user directory, or these files. The
  config node has to keep its id, because the file with the devices is named
  after it. A copied flow file keeps the ids.
- **Export and import** carry less: an exported flow holds the public key,
  but neither the private key nor the registration code nor the devices. The
  editor does not show the private key again, so it cannot be copied out of
  the dialog. If you want to carry a key pair from one Node-RED to another by
  hand, make it outside of Node-RED, keep it in a safe place and paste both
  keys into the config node:

  ```bash
  npx web-push generate-vapid-keys
  ```

  The command comes with the `web-push` library that this package uses and
  prints a public and a private key in the form the config node expects.
- **A new address**: a subscription belongs to the address of the page. If
  the host name or the path changes, every device has to subscribe again at
  the new address. Its old entry stays until its push service reports it as
  gone. Remove it in the device list; otherwise the device may get every
  notification twice.
- **Lost keys**: with a new key pair the devices stay in the list, and each
  one subscribes again by itself the next time it opens the page, see
  [New VAPID keys](#new-vapid-keys).
- **Lost devices**: without the file with the devices the list starts empty,
  and every device has to enable notifications on the page again.

## Troubleshooting

Start with a test. A subscribed device can test itself with **Send test
notification** on its subscription page. In the device list of the
`web push config` node, **Send test** sends to one device and shows what its
push service answered. The list also shows
when a notification for a device was last accepted and why the last ones
failed. The send node reports the same in `msg.webPush.results`, and its
second output carries the reason when nothing was sent.

### Answers of the push services

| Answer | Meaning | What helps |
| --- | --- | --- |
| `201` | Accepted. The push service delivers the notification when it reaches the device. | If nothing shows up, see below. |
| `401`, `403` | The push service does not accept the VAPID signature. | Most often the keys were replaced after the device subscribed: let the device open the subscription page, see [New VAPID keys](#new-vapid-keys). Otherwise check the clock of the Node-RED machine, because a signature is valid for a limited time only, and the **Subject**: it has to be a `mailto:` address or an `https:` URL that the push service accepts. |
| `404`, `410` | The subscription no longer exists: notifications were switched off on the device, the home screen app was removed, or the browser data was cleared. | Nothing. The device is removed from the list and can subscribe again. |
| `413` | The notification is too large for the push service. | Send less text or less `data`. The node itself refuses more than 3072 bytes. |
| `429` | Too many notifications in a short time. | Send less often. |
| `500` and above | The push service has an error of its own. | Nothing, if it does not last. |

Other texts: `push service not reachable` and `push service timed out` mean
that Node-RED did not get through to the push service, so check the internet
connection and the DNS of the machine. For anything else see the table of
`error` texts under [web push send](#web-push-send). The send node reports
`429`, `500` and above and a missing connection only after two further
attempts within a minute.

### Accepted, but nothing shows up

An accepted notification is not yet a shown one. Check on the device:

- the notification settings of the system for the browser or the home screen
  app, and modes such as Do Not Disturb or Focus,
- on a computer: whether the browser is running. Browsers usually show
  notifications only while they run,
- **Urgency**: a device that saves energy may hold back everything below
  `high`,
- **TTL**: with `0` the notification is dropped if the device is not reachable
  at that moment. A test notification is dropped after five minutes.

### A device cannot subscribe

| What the device shows | Cause |
| --- | --- |
| An error page with `404`, or something else instead of the page | The status of the subscribe node is red and says why; or the address is not `https://<host><httpNodeRoot><Path>/`; or the proxy does not pass the path on. |
| *Web Push only works over HTTPS (or localhost).* | The page was loaded over plain HTTP. |
| *On iPhone and iPad: add this page with Share → Add to Home Screen …* | The page runs in the browser, not as a home screen app. |
| *This browser does not support Web Push notifications.* | An old browser, a private window or a browser inside another app. On iPhone and iPad: iOS older than 16.4. |
| *Notifications are blocked for this page.* | Notifications were refused earlier. Allow them in the settings of the browser, on iPhone and iPad in the system settings of the app. |
| *The registration code is not correct.* | The code differs from **Reg. code** of the subscribe node. After a change of the code a deploy is needed. |
| *Too many wrong registration codes.* | Ten wrong codes paused the registration for up to ten minutes. |
| *Too many new registrations.* | **New per hour** is reached. |
| *That did not work: subscription limit reached* | **Max. subscriptions** is reached. Remove a device or raise the limit. |
| *The server does not accept the push service of this browser.* | The browser uses a push service that is neither [on the list](#how-delivery-works) nor among the **Push services** of the config node. The Node-RED log names its host, at most once per hour. |
| *That did not work: cross-site request rejected* | A proxy does not pass the host name on, see [Behind a reverse proxy or a tunnel](#behind-a-reverse-proxy-or-a-tunnel). |
| *This device has been blocked …* | The device is blocked in the device list. |

The page can show more messages later on:

| What the device shows | Cause |
| --- | --- |
| *The server does not know this yet. …* | Notifications were switched off while Node-RED could not be reached. They are off on the device. The entry in the device list goes when the page is opened again, or with the next notification. |
| *The push service no longer knows the registration of this device. …* | A test from the page was answered with `404` or `410`: the subscription no longer exists at the push service. The device was removed from the list. **Enable notifications** subscribes it again. |
| *Too many requests in a short time.* | The device asked for more than five tests or ten new names within five minutes. |

### iPhone and iPad

- Notifications need iOS or iPadOS 16.4 or later and the page as an app on
  the home screen: open the page in Safari, tap *Share → Add to Home Screen*
  and open the app from there.
- Notifications have to be enabled with a tap inside the home screen app.
- The home screen app keeps its own data, apart from Safari. A login in front
  of the page may be asked for once more inside the app.
- Name and icon of the home screen app are fixed when it is added. To change
  them, remove the app and add it again.
- Removing the app from the home screen ends its subscription. Added again,
  it is a new device: it needs the registration code, and it counts towards
  **Max. subscriptions** next to its old entry, which stays until the next
  notification for it fails. Remove the old entry in the device list first if
  the limit leaves no room.
- iPhone and iPad show the icon of the app. `icon` and `image` have no effect,
  and a `tag` does not replace an older notification.

## Security

- The VAPID private key is only stored as a Node-RED credential. It never
  appears in messages, status texts, logs or error messages.
- The registration code is stored as a Node-RED credential as well. It is not
  part of exported flows and never appears in messages, status texts or logs.
- Subscription endpoints must use `https` and belong to a known push service, or
  to a host that the config node names under **Push services**.
- Error messages name only the push service host and HTTP status, not the full
  endpoint URL (which identifies a device).
- The device list of the editor and the `web push devices` node never contain
  keys or endpoints. Device names are shown as text, never as HTML.
- The QR code of the subscribe dialog is drawn in the editor by a file of
  this package. No address is sent to a service for it, and it never holds
  the registration code.
- Push messages are encrypted end to end (`aes128gcm`).
- The last messages of each device are stored on the Node-RED machine without
  encryption, in a file that only the user of Node-RED may read. Set
  **History** to `0` if they must not be stored.

## Limits

- No delivery confirmation: HTTP 201 means the push service accepted the
  message, not that the device showed it.
- No queue: what a push service did not accept within a minute is given up.
  `msg.webPush` of the send node tells a flow about it.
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
