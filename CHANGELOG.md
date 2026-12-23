# Changelog

## 1.0.0 (2026-12-23)

The first stable version. New since 0.13.1: each send node says whether a tap
on its notifications opens the list of messages or the click URL, and the hints
in the dialogs are shorter. The versions 0.14.x were test versions that were
never published.

### Added

- `web-push send`: **Tap opens** chooses what a tap on the notification opens.
  *List of messages* is the default and what 0.13.1 does. *Click URL* opens the
  click URL at once, for devices that reach the target but not the subscription
  page, or where a login stands in front of that page. The message is in the
  list all the same and counts as unread until the list is opened. A message
  without a click URL opens the subscription page in either case.
- `msg.payload.tapOpens` sets this for one message: `"list"` or `"url"`.

### Changed

- The hints below the fields of all dialogs are shorter, and five of them are
  gone. What they no longer say is in the help of the nodes.

### Updating

- Nothing has to be done. Send nodes that exist already keep opening the list.
- Whoever set **History** to `0` only to have a tap open the click URL can
  switch the list on again and choose *Click URL* in **Tap opens**.

## 0.13.1 (2026-12-23)

A tap on a notification opens the list of messages first, and the app shows
the page of a message without the bars of a browser. 0.13.0 was a test version
that was never published.

### Added

- In the app on the home screen, the click URL of a message opens inside the
  app when it is a page on the same server as the subscription page. A narrow
  line above it leads **Back** to the messages; the back gesture or key does the
  same. **Open in browser** at the right of that line opens the page on its own.
  Addresses of other servers open as before, and so does a page that does not
  let itself be shown inside another one (`X-Frame-Options: DENY`). In a browser
  tab nothing changes.

### Changed

- A tap on a notification leads to the list of messages, and a tap on the
  message there leads to its click URL. Until now the notification opened the
  click URL itself. So every message that was tapped counts as read, too. With
  **History** at `0` there is no list, and a tap opens the click URL at once, as
  before.

### Updating

- The page has to be reachable for a tap on a notification, not only while a
  device subscribes. Where it is not, set **History** to `0`: a tap then opens
  the click URL directly.
- An app that is on the home screen already does not have to be added again.

## 0.12.0 (2026-12-23)

The icon of the app shows how many messages are unread, and single messages
can be deleted from the list on the page. The versions 0.11.x were test
versions that were never published.

### Added

- On iPhone and iPad the icon of the home screen app carries the number of
  unread messages, also while the app is closed. A message is read once the
  page with the list was open after it. Chrome and Edge show the number at the
  icon of an installed app on Windows and macOS. Android has no number for web
  apps: it marks the icon itself while a notification is open.
- A swipe to the left on a message in the list shows a **Delete** button, and
  a long swipe deletes the message at once, as in the mail app of a phone. On a
  computer a **×** on the message shows the button. A tap anywhere else keeps
  the message. It leaves the list of this device only: other devices that got
  it keep it.
- The page has a new route, `POST <path>/delete-message`.

### Changed

- A message without a `badge` of its own now sets the number at the icon. Until
  now it left the number alone. A `badge` in the payload comes first, as
  before, and the page does not take that number away. With **History** at `0`
  nothing is counted.

### Updating

- Messages that were sent before the update count as read.
- Behind a reverse proxy that lets only single paths of the page through, the
  new route has to be added.

## 0.10.0 (2026-12-22)

The page shows a device its last messages, also the ones that were gone from
the screen before anyone read them.

### Added

- The page opens with the last messages that were sent to the device. New ones
  stand at the top and are marked, the others follow by day, and a tap on a
  message opens its click URL. While the page is open, it asks for new messages
  every 15 seconds. Every device sees only its own.
- `web-push config`: **History** sets how many messages are kept for each
  device, 20 unless set otherwise and at most 100. `0` switches the list off
  and deletes what was kept.
- The page has a new route, `POST <path>/messages`.

### Changed

- On the page of a subscribed device the name, the test and the button that
  disables notifications are folded away under **Settings**, below the
  messages. With **History** at `0` the page looks as before.

### Updating

- The list is on after the update, also for config nodes that exist already,
  and starts empty. It fills with the messages sent from then on.
- For the list Node-RED stores title, text, click URL and time of these
  messages in `<config-node-id>.messages.json` next to the subscriptions, not
  encrypted. Only the user of Node-RED may read the file. Set **History** to
  `0` if messages must not be stored there.
- Behind a reverse proxy that lets only single paths of the page through, the
  new route has to be added.

## 0.9.0 (2026-12-22, not published to npm)

Every device gets a name, so that the device list says which one is which.

### Changed

- The page: a new device needs a name before it can enable notifications. The
  field was optional until now, and devices without a name could hardly be told
  apart in the device list.
- On Android, Chrome, Edge and Samsung Internet tell the page the model of the
  device. The page offers it as the name, for example `Pixel 7`. Samsung
  devices often give a code such as `SM-S911B`. The name can be changed before
  and after enabling.
- iPhone, iPad, Firefox and computers tell no model. There the field is empty
  and shows an example, such as `e.g. Anna’s iPhone`.
- A device can change its name on the page, but no longer remove it. The device
  list of the config node still can.

### Updating

- Nothing has to be done. Devices that are subscribed without a name keep
  getting notifications. The page asks them for a name the next time they open
  it.

## 0.8.0 (2026-12-22)

The first version on npm.

Fewer lost notifications and fewer surprises: a tap can lead to a page of your
choice for every send node at once, a notification survives a short failure of
the network or of a push service, further push services are allowed by name,
and the subscribe node says when its path is taken. Existing subscriptions,
keys and flows keep working. Only who had switched on push services other than
the known ones has to do something, see "Updating".

### Added

- `web-push config`: **Click URL** sets where a tap on a notification leads
  when neither `msg.payload.url` nor the send node names a target. Test
  notifications lead to the same place. With an empty field a tap opens the
  subscription page, as before.
- A click URL may be a path such as `/dashboard`: in the config node, in the
  send node and in `msg.payload.url`. A path belongs to the host name under
  which the device opened the subscription page.
- `web-push send`: a notification that fails for a passing reason is tried
  again up to two times within a minute. That is when a push service is
  overloaded (`429`) or has an error of its own (`5xx`), when it does not
  answer in time, and when the network has no way to it.
  - Only the devices concerned get another attempt. A pause that a push
    service asks for (`Retry-After`) is respected, and the TTL counts from the
    first attempt.
  - Results have the new field `attempts` if it took more than one, and the
    status shows for example `retrying 2` meanwhile.
  - An older message is not repeated once a newer one with the same tag or
    topic got through. Its result then says `replaced by a newer message`.
- `web-push subscribe`: the node notices when somebody else answers under its
  path. It then shows `path already in use` in red, and the log names the
  other node or the Node-RED editor. Until now the node was green while nobody
  could reach the page. The dialog warns as soon as a path is typed that
  another node uses.
- The page says when the push service of a browser is not allowed (reason
  `unknown-push-service`), and the log names the host of that service, at most
  once per hour.

### Changed

- `web-push config`: **Push services** takes the place of **Endpoints**. It
  names further push services by their host, next to the ones of the known
  browsers, and every other host stays blocked. The old switch let any host
  in, also those inside your own network.
- `web-push send`: a message whose notification has to be repeated leaves the
  node up to about a minute later.
- `endpointHost` in results, events and lists, the device list and the log
  name the port of a push service as well, unless it is 443. That is how
  **Push services** expects it.
- The dialogs mark a click URL that is neither an address nor a path, and a
  push service that is no host name, and say what the field expects.

### Fixed

- The page: switching notifications off works when the server cannot be
  reached. It takes effect on the device at once, and the server learns of it
  when the page is opened again. Until now the device stayed subscribed and
  the page showed an error.
- `POST <path>/unsubscribe` and the field `replaces` of `POST <path>/subscribe`
  find a device in every spelling of its endpoint.
- `web-push send`: `true` and `false` as `msg.payload` become the text of the
  notification, like a number. Until now they were an error.
- An HTTP In node with the same path took the page along when it was changed
  or removed. The page now returns with the same deploy.

### Updating

- If **Allow push services other than the known browser services** was
  switched on: open the config node, enter the host names of your push
  services under **Push services** and deploy. Until then the devices of such
  a service get nothing, and the log says so when Node-RED starts.
- If it was off, nothing has to be done. Opening a config node and closing it
  with **Update** leaves something to deploy, because the node gains the new
  fields. That is harmless.

## 0.7.1 (2026-12-21, not published to npm)

### Fixed

- `web-push subscribe`: the hint below **Address** no longer promises the
  address of the editor to an editor that has none to give. An empty field
  stands for the address of the editor only where the editor itself was
  loaded over HTTPS. The hint said "Empty: the address of this editor." in
  every editor, while an editor that was loaded without HTTPS showed the row
  **Page** with a placeholder, without a link and without a QR code. The hint
  now ends with the sentence that is true in the editor at hand: an editor
  without HTTPS says that its own address is of no use to devices, and that
  there is no link and no QR code without an address in the field. What the
  dialog does is unchanged.
- The help of the node says what the row **Page** shows in an editor that was
  loaded without HTTPS.

## 0.7.0 (2026-12-21, not published to npm)

Comfort for the subscription page and the editor: a device can test itself
and change its name on the page, the page follows the language and the colour
scheme of the device, the subscribe dialog shows the address of the page as a
link and as a QR code, and the send node can read its title, click URL and
icon for each message. Existing subscriptions, keys and flows keep working.

### Added

- The subscription page:
  - **Send test notification** for a subscribed device. It sends one
    notification to that device alone, with the **App title** as its title,
    the word for a test in the language of the page and the time of day, and
    the page says that it was sent. A test that cannot be delivered within
    five minutes is dropped.
  - A subscribed device sees the name under which it is listed, also a name
    that the device list gave it, and changes it with **Save name** or the
    return key. An empty name takes the name away.
  - A sentence at the top says what the page is for.
  - The page follows the dark colour scheme of a device.
- `web-push subscribe`: **Language** has the new choice *Automatic (language
  of the browser)*. Each device then gets German or English as its browser
  asks for it, and the test notification of the page comes in that language.
  New nodes start with it.
- `web-push subscribe`: the new row **Page** of the dialog shows the address
  of the page as a link and as a QR code for the camera of a phone or tablet.
  The dialog takes the address of Node-RED from the new field **Address**, or
  from the editor itself when that runs over HTTPS.
  - The QR code is drawn in the editor by a file of this package
    (`resources/qr.js`). The package got no new dependency, and no address is
    sent to a service. The code holds the address of the page and never the
    registration code.
- `web-push subscribe`: two routes for the page, `POST <path>/rename` and
  `POST <path>/test`. Both name the device by the endpoint of its
  subscription and follow the rules of the other `POST` routes: only
  `application/json` up to 8 KB, only from the page itself, and through
  `httpNodeMiddleware`.
  - One device gets five tests and ten new names within five minutes. After
    that the routes answer `429` with the reason `too-many-requests` and a
    `Retry-After` header.
  - A blocked device gets `403` with the reason `blocked`, and a device that
    the server does not know `404` with `not-registered`. The page then
    registers the device again, as a visit does.
  - A test that the push service answers with `404` or `410` removes the
    device, answers `410` with the reason `expired`, and the page shows the
    device as not subscribed.
- `web-push subscribe`: the node sends `updated` when a device changed its
  name on the page, and `unsubscribed` when a test from the page found the
  subscription gone.
- `web-push send`: **Title**, **Click URL** and **Icon URL** hold a text, as
  before, or name where the value is read for each message: a property of
  `msg`, a value of the flow or global context, or an environment variable.
  A place that holds nothing counts as an empty field.

### Fixed

- The dialogs of the config, subscribe and send nodes open as wide as the
  dialogs of Node-RED itself, 500 to 526 pixels. Since the explanations below
  the fields (0.6.0), Node-RED made a dialog as wide as its longest
  explanation: 993 pixels for the config and the send node. In a browser
  window with less room than that, the right part of the subscribe and send
  dialogs was cut off, and the config dialog had to be scrolled sideways. The
  explanations, the long label of **Endpoints**, the address in the row
  **Page** and the device list now wrap within the width that a dialog has.
- `web-push subscribe`: **Language** shows its choice in full. *Automatic
  (language of the browser)* did not fit into the field.
- `web-push devices`: **Action** shows its choices in full. Since 0.5.0 three
  of the five did not fit into the field.

### Changed

- `web-push subscribe`: the dialog shows the address of the page in the row
  **Page**, no longer below **Path**.
- `POST <path>/subscribe` answers with the name under which the device is
  listed: `{ "ok": true, "name": "..." }`, without `name` for a device that
  has none.
- The page shows the name field to a subscribed device as well. Until now it
  was only there for the registration.
- The example flow has the new fields, and its subscribe node uses the
  automatic language.
- README: the table of German labels also lists the choices of the
  `web push devices` node, so that it covers every label and choice that the
  README names.

### Updating

- Nodes of existing flows keep their settings: a subscribe node its language,
  a send node its texts. Opening such a node and closing it with **Done**
  marks it as changed, because it gains the new fields. That is harmless.
- A page that is open on a device during the update loads the new script with
  its next visit. Nothing has to be done on the devices.

## 0.6.0 (2026-12-20, not published to npm)

Texts and help: the editor shows the nodes in German and English, every
setting is explained where it is set, and the help and the README answer what
they left open. Flows, devices, keys and stored data are not affected, and the
texts that a flow can evaluate did not change.

### Added

- German and English for the editor: the four dialogs, the device list with
  its messages and questions, the labels of the outputs and the help. The
  editor chooses as it does for Node-RED itself: the language of the browser,
  or **User Settings → View → Language**. Every other language gets English.
  - Status texts, `msg.webPush`, error texts and log lines are English in
    every language, because flows evaluate them. Palette labels, node names
    and terms of the protocol such as Subject, Tag, TTL, Urgency and Topic are
    not translated either. README lists the German names of the fields.
- Every field of the four dialogs has a short explanation below it.
- `web-push subscribe`: the dialog shows below **Path** where devices find
  the page, with the `httpNodeRoot` of this Node-RED, and warns as long as no
  registration code is set.
- The help of all four nodes is rewritten. New in it:
  - `web-push send`: every setting, the difference between **Tag** (replaces
    a notification that a device shows) and **Topic** (replaces a message that
    waits at the push service), all fields of `msg.webPush.results` including
    `expired`, what the texts in `error` mean, what iPhone, iPad and Safari
    do not show, and the status texts.
  - `web-push subscribe`: how to protect the page, at the top; the full
    address with `httpNodeRoot`; every status text; and that each visit of a
    subscribed device sends `updated`.
  - `web-push config`: keeping and backing up the key pair, pasting keys that
    exist already, the risk of the **Endpoints** option, and where the file
    with the subscriptions is and what happens to it.
- README: new sections **Languages**, **Behind a reverse proxy or a tunnel**
  (with examples for nginx and a Cloudflare tunnel), **Backup and moving** and
  **Troubleshooting** (the answers 401, 403, 404, 410, 413 and 429 of the push
  services, the messages of the page, and what goes wrong on iPhones).

### Changed

- The config node is called `web push config` in the title of its dialog and
  in the help, like the other nodes. Its type is still `web-push config`.
- The device list words the answers of the server that it expects itself, in
  the language of the editor. For a config node with an invalid subject or
  key pair it now says so instead of `web-push config is invalid`.
- The **Subject** field no longer suggests `mailto:admin@example.com`, and the
  example flow comes without a subject: the placeholder and the quick start
  ask for your own address. A config node without a subject stays invalid
  until one is entered.

## 0.5.1 (2026-12-20, not published to npm)

### Fixed

- `web-push config`: the dialog showed an empty line under **Generate VAPID
  keys**. It is the frame for the message that follows new keys, and without a
  text it stood there as an empty bar, a dark one in a dark editor. The line
  now appears only together with its message.

## 0.5.0 (2026-12-20, not published to npm)

Device management: the editor shows who subscribed, a device can be renamed,
tested, blocked and removed, and a notification can go to single devices by
name. Existing subscriptions, keys and flows keep working.

### Added

- `web-push config`: the dialog lists the devices that subscribed with the
  config node, with their name, push service, registration, last visit, the
  last notification that a push service accepted, and how many failed since
  then and why. A device can be renamed, tested with a test notification,
  blocked, unblocked and removed. The list takes effect at once, without a
  deploy.
  - It uses two new routes of the editor:
    `GET <httpAdminRoot>/webpush-admin/<config-node-id>/devices` (permission
    `web-push.read`) and
    `POST <httpAdminRoot>/webpush-admin/<config-node-id>/devices/<device-id>/<action>`
    with `rename`, `block`, `unblock`, `remove` or `test` (permission
    `web-push.write`). The `POST` route only accepts `application/json` that
    the editor itself sent.
- New node `web-push devices` (palette label `web push devices`): lists the
  devices for a flow, or removes, blocks and unblocks the devices named in
  `msg.devices`.
- `web-push send`: **Send to: Devices by name** sends to the devices named in
  the new **Devices** field or in `msg.devices`, by name or by id. Several
  devices may share a name. `msg.webPush.unknown` lists the names that matched
  no device, and the entries of `msg.webPush.results` carry the `id` of a
  stored device.
- `web-push send`: `msg.pushOptions` sets `ttl`, `urgency` and `topic` for one
  message.
- Blocking: nothing is sent to a blocked device. It stays in the store, counts
  towards **Max. subscriptions** and cannot lift the block by opening the
  page, by unsubscribing or by renewing its subscription. The page tells it
  that it is blocked (`403` with the reason `blocked`), and the subscribe node
  sends no message for it.
- `web-push subscribe`: `msg.payload.id` names the device, `unsubscribed`
  carries the name and `msg.subscription` as it was stored, and `updated`
  carries `msg.replaces`, the old endpoint, when a device came with a new
  subscription. A flow that keeps its own list can now tell which entry a
  message is about.
- The store keeps an id for each device, the block, and when notifications
  were last accepted or refused. Entries of older versions get their id when
  the file is first read. Delivery times are written at most every 30 seconds
  and when the config node closes.
- The example flow also sends to one device by name and lists the devices.

### Fixed

- After new VAPID keys the old subscriptions failed for good, and each device
  had to disable and enable notifications by hand. The page now notices that
  its subscription belongs to another key, subscribes again and takes over
  its entry, with its name and without the registration code. If the browser
  wants a tap for that, the page asks for one.

### Changed

- `web-push send`: *All stored subscriptions* is now called *All devices*. It
  skips blocked devices, and with only blocked devices the message goes to
  output 2 with `all devices are blocked`.
- `web-push subscribe`: the status counts blocked devices on their own, such
  as `2 subscribed, 1 blocked`.
- The text before new VAPID keys are generated now says that devices renew
  their subscription by themselves.

## 0.4.0 (2026-12-20, not published to npm)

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
