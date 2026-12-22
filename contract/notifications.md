# Notifications

The `notifier` platform service reaches the owner: it delivers notifications as Web Push
messages to the admin app installed on the owner's devices (an installable web app; no native
app). Any service notifies the owner by publishing one event; it never calls the notifier and
knows nothing about devices. The notifier knows nothing about the services: it shows what the
event says.

## Asking for a notification

A service publishes `<service>.notification.requested` on the `events` exchange
(`contract/events.md`), with `source` = the service. The notifier's queue binds
`*.notification.requested`.

The type keeps the convention (`service.entity.pastTenseAction`, the sender's name first), so
the sender is visible in the type, in the routing key and in the labels that list a service's
events. The notifier owns no event type that others publish.

**`data` is the exception to thin payloads:** the notifier cannot read the content back from
the sender (it knows no other service's API), and a notification must still go out when the
sender is down. So `data` carries the whole notification:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `dedupeKey` | string, 1–200 characters | yes | The notification's identity for its sender. The notifier delivers each `(source, dedupeKey)` once, ever: a repeated event (at-least-once delivery, a retry, a second run of a job) is recorded and dropped. To notify again about the same thing, use a new key (for example with the date: `garmin-key-expiry:2026-12-20`). |
| `title` | string, 1–100 characters | yes | The notification's title. Plain text. |
| `text` | string, at most 300 characters | no | One or two lines under the title. Plain text. |
| `link` | admin link, at most 500 characters | no | Where a tap leads: a path in the admin app (section "Links"). Without it, a tap opens the admin app's notifications screen. |
| `urgency` | `low`, `normal`, `high` | no, default `normal` | Shown in the admin app; `high` also goes through quiet hours. Every push is sent with the Web Push `Urgency: high` header whatever this says: phones hold back lower ones while idle. |
| `channels` | `push`, `email`, `push-then-email`, `both` | no, default `push-then-email` | How it reaches the owner (section "Channels"). The owner's choice for the sender wins. |
| `expiresAt` | DateTime | no | After this the notification is no longer worth sending (held by quiet hours, or devices offline): it is recorded as expired, not sent. Default: 24 hours after the request. |
| `group` | string, 1–200 characters | no | Notifications of one sender with the same group are one thing on a device: a new one replaces what is still shown of the group. Default: none (each notification stands alone). |
| `sticky` | boolean | no, default `false` | Dismissing it on the device shows it again at once, silently; it ends when one of its buttons or the notification itself is tapped, or a newer one of its group replaces it. Push only: email ignores it. |
| `silent` | boolean | no, default `false` | Shown without sound or vibration (for repeats of something already shown). |
| `actions` | list of at most 2 `{ title, link }` | no | Buttons on the notification. `title` 1–30 characters, plain text; `link` an admin link (section "Links"). A tap opens the link in the admin app, which does the work: the device has no login and calls no API. |

Longer text is cut to the limit with `…`; a missing or invalid required field (or a `link` that
is not an admin link), an invalid `group`, `sticky` or `silent`, or an invalid `actions` (more
than two, or an entry without a valid `title` and `link`) is recorded as rejected with the
reason, and nothing is sent. Nothing in
`data` is a secret, but it is the owner's: senders put no more in it than the owner should read
on a locked phone screen.

```json
{
  "type": "wornways.notification.requested",
  "source": "wornways",
  "subject": "01a20e66-74dc-7c08-bbe1-507e47e85ecc",
  "data": {
    "dedupeKey": "video-rendered:01a20e66-74dc-7c08-bbe1-507e47e85ecc",
    "title": "Video ready",
    "text": "Morning ride, 42 km: the replay video is rendered.",
    "link": "/videos/01a20e66-74dc-7c08-bbe1-507e47e85ecc",
    "urgency": "low"
  }
}
```

`subject` is the id of what the notification is about, when there is one (else the event id).

## Links

A link into the admin app is a path starting with `/` (no scheme, no host, at most 500
characters), the admin app's own route: `/videos/<id>`, `/activities/<id>`. Notifications and
search results use the same form. The admin app resolves it against its own address, so no
notification can lead outside the platform.

## Withdrawing

When what a group's notification was about is settled elsewhere (a reminder done in Claude or on
the computer), the sender withdraws the group, so the device does not keep showing it (a sticky
one would come back after every swipe). A sender publishes `<service>.notification.withdrawn`,
`source` = the service; the notifier's queue binds `*.notification.withdrawn`.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `dedupeKey` | string, 1–200 characters | yes | As for a request: each `(source, dedupeKey)` is handled once. |
| `group` | string, 1–200 characters | yes | The group to withdraw. |
| `title` | string, 1–100 characters | yes | What the calm notification says when one has to be shown, for example "Done: Lunch". Plain text. |
| `text` | string, at most 300 characters | no | A line under it, for example "Snoozed until 13:00". Plain text. |

- Notifications of the group still waiting to go (queued, held) are not sent: they end as
  `WITHDRAWN`.
- If the group's newest notification was sent by push (at least one device took it), a
  **withdraw message** goes to every device at once (quiet hours do not hold it; `TTL` one day):
  `{ "kind": "withdraw", "id": "…", "group": "<source>:<group>", "title": "…", "text": "…" }`.
  Otherwise nothing is pushed. Email: nothing.
- A withdrawal is kept in the history as a row of its own (`kind` `WITHDRAWAL`), with its
  deliveries, so a failed one is visible; one that pushed nothing ends as `SENT` with no
  deliveries. Withdrawals publish no `notifier.notification.*` events.
- An invalid withdrawal is recorded as rejected with the reason, as a request is.

Why a calm notification: Chrome on Android adds "This site has been updated in the background"
when a push ends with nothing of the site shown, so a withdraw message that only closed the
notification would leave that notice instead. A calm, silent, ordinary notification in its place
does not, and one swipe clears it.

## Delivery

- **Devices:** each installed admin app that allowed notifications registers once (the admin
  API below) with its push subscription: the push service's endpoint and its keys (`p256dh`,
  `auth`). The endpoint is a capability URL: kept in the notifier's database, never shown in
  the API.
- **Web Push:** messages are encrypted for each device (`aes128gcm`, RFC 8291) and signed with
  the platform's VAPID key (RFC 8292; subject `https://admin.<domain>`). The key pair is made
  once by `bin/platform-services` into the notifier's settings
  (`var/platform-services/notifier.env`: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`), which the
  backup keeps: a new key pair would cut off every device until it registers again.
- **The message** (the encrypted payload, under the push services' 4 KB limit):

  ```json
  { "id": "01a2…", "title": "Video ready", "text": "Morning ride, 42 km: …",
    "link": "/videos/01a2…", "urgency": "low", "requestedAt": "2026-12-14T07:02:11.120Z" }
  ```

  A notification asked for with `group`, `sticky`, `silent` or `actions` carries them too;
  `group` is prefixed with the source (`<source>:<group>`), so two senders' groups never meet:

  ```json
  { "id": "01a3…", "title": "Lunch", "link": "/automations/reminders/01a1…",
    "urgency": "normal", "requestedAt": "2026-12-22T11:00:00.000Z",
    "group": "automations:reminder:01a1…", "sticky": true,
    "actions": [
      { "title": "Done", "link": "/automations/reminders/01a1…/done?occurrence=2026-12-22%403" },
      { "title": "Snooze 1h", "link": "/automations/reminders/01a1…/snooze?occurrence=2026-12-22%403&for=1h" }
    ] }
  ```

  `group` is left out when not asked for, `sticky` and `silent` when false, `actions` when empty.

  `TTL` = the seconds until `expiresAt`.
- **Every device** gets every notification. A push service's 404 or 410 means the subscription
  is gone: the device is removed. Other failures are retried (three times, backing off) and then
  recorded as failed for that device.
- **Quiet hours:** a setting of the owner (default 22:00–07:00, `Europe/Budapest`; off when
  empty). A `low` or `normal` notification asked for in quiet hours is held and sent when they
  end, unless it expired; `high` is sent at once.
- **No device:** a push-only notification is recorded (`NO_DEVICE`) and shows in the history; a
  `push-then-email` one is emailed instead (section "Channels").

## Channels

A notification goes by push (the devices above), by email, or both. The sender asks with
`channels`; the owner can choose the channels per sender on the Notifications screen (the admin
API's `setNotificationChannels`), and that choice wins, for what the sender asks from then on.
The channels are settled when the request arrives and kept with the notification.

- `push`: to the devices only, as above.
- `email`: to the owner's address only.
- `push-then-email` (the default): by push; by email once no device took it after its retries
  (about 6 minutes), or at once when no device is registered.
- `both`: by push and by email in the same round.

**Email** goes from the owner's Gmail to the owner's address, through the Gmail API with a
connection granted to the notifier (provider `gmail`, scope `gmail.send` only: the notifier never
reads the mailbox). The address is the owner's setting (`setNotificationEmail`): `gmail.send`
cannot read the account's address. The subject is the title; the body is plain text: the text,
the link as a full address in the admin app (`https://admin.<domain>/…`), each action as its
title and full address under it, and the sender. `group`, `sticky` and `silent` do not apply to
email. Being
sent mail of the owner's (Gmail's `SENT` label), it is never announced as new mail
(`mail.message.received`).

- A notification is emailed once. A failing email is tried again after 10 seconds, 1 minute and
  5 minutes; an `email` notification then goes by push.
- Without a Gmail connection (none granted, or it fails) email is **unavailable**: not tried
  again; an `email` notification goes by push, the others by push only, and the history shows
  the email delivery with the reason. Without an address, email is left out.
- Delivered by any channel, the notification is sent (`notifier.notification.sent`); a channel
  still failing does not hold it. Nothing left to try: failed, with every channel's reason.
- Quiet hours hold email as they hold push; `high` goes through both.
- **History** is kept 90 days, then removed. It is a log, not the owner's content: no soft
  delete, no restore. The owner can delete one notification (`deleteNotification`) or clear the
  history (`clearNotificationHistory`), for good; a notification still waiting to go (queued,
  held) is never deleted: deleting it is refused (`NOT_FINISHED`), clearing leaves it. Nothing is
  announced: a sender never learns of it.

## Events the notifier publishes

| Type | When | `data` |
|---|---|---|
| `notifier.notification.sent` | At least one device accepted it, or it was emailed | `{ id, source, dedupeKey }` |
| `notifier.notification.failed` | No channel delivered it (all failed, no device and no email, rejected, or expired) | `{ id, source, dedupeKey, status }` |

A sender that needs to know (rarely) binds these, filtering on `source`.

## Admin API

On gateway-admin only (the notifier has no public subgraph). Conventions as in
`contract/graphql-conventions.md`.

```graphql
type Query {
  "The VAPID public key (uncompressed P-256 point, base64url) for PushManager.subscribe."
  pushPublicKey: String!
  pushDevices(first: Int, after: String): PushDeviceConnection!
  notifications(first: Int, after: String, status: NotificationStatus): NotificationConnection!
  notification(id: ID!): Notification
  notificationSettings: NotificationSettings!
}

type Mutation {
  "Registers this device, or updates it when the endpoint is already registered."
  registerPushDevice(input: RegisterPushDeviceInput!): RegisterPushDevicePayload!
  unregisterPushDevice(id: ID!): UnregisterPushDevicePayload!
  "Sends a test notification to one device, or to all when deviceId is null; byEmail: to the email address instead."
  sendTestNotification(deviceId: ID, byEmail: Boolean = false): SendTestNotificationPayload!
  updateNotificationSettings(input: NotificationSettingsInput!): UpdateNotificationSettingsPayload!
  "Sets (or clears) the address notifications are emailed to."
  setNotificationEmail(input: NotificationEmailInput!): NotificationSettingsPayload!
  "Sets the channels for one sender's notifications from now on, or (null) back to what it asks."
  setNotificationChannels(input: NotificationChannelsInput!): NotificationSettingsPayload!
  "Deletes one notification from the history, for good. One still waiting to go is refused (NOT_FINISHED)."
  deleteNotification(id: ID!): DeleteNotificationPayload!
  "Deletes every notification that ended, for good; the ones still waiting to go stay."
  clearNotificationHistory: ClearNotificationHistoryPayload!
}

input RegisterPushDeviceInput {
  endpoint: String!
  p256dh: String!
  auth: String!
  "What the owner calls the device, for example 'Phone'."
  name: String!
}

type PushDevice @key(fields: "id") {
  id: ID!
  name: String!
  registeredAt: DateTime!
  lastSentAt: DateTime
  lastFailedAt: DateTime
}

enum NotificationStatus { QUEUED HELD SENT FAILED EXPIRED NO_DEVICE REJECTED DUPLICATE WITHDRAWN }
"A notification asked for, or the withdrawal of a group (section \"Withdrawing\")."
enum NotificationKind { NOTIFICATION WITHDRAWAL }
enum NotificationUrgency { LOW NORMAL HIGH }

type Notification @key(fields: "id") {
  id: ID!
  kind: NotificationKind!
  "The service that asked (the event's source)."
  source: String!
  dedupeKey: String!
  title: String!
  text: String
  link: String
  urgency: NotificationUrgency!
  "The sender's group, as it asked (without the source prefix)."
  group: String
  sticky: Boolean!
  status: NotificationStatus!
  requestedAt: DateTime!
  sentAt: DateTime
  expiresAt: DateTime!
  "Why it was rejected, failed or expired."
  reason: String
  deliveries: [NotificationDelivery!]!
}

type NotificationDelivery {
  device: PushDevice
  status: NotificationDeliveryStatus!
  at: DateTime!
  error: String
}

enum NotificationDeliveryStatus { SENT FAILED GONE }

type NotificationSettings {
  "HH:MM, or null when quiet hours are off."
  quietHoursStart: String
  quietHoursEnd: String
  "An IANA time zone."
  timeZone: String!
}
```

Payloads follow the conventions (`{ pushDevice, userErrors }`, `{ notification, userErrors }`,
`{ notificationSettings, userErrors }`). A duplicate of an earlier notification is recorded once
as `DUPLICATE` per repeat, so the history shows that a sender is repeating itself.

**Tools for Claude** (`mcp-tools/admin.graphql`): `notifier_list_notifications` (recent
notifications and their status) and `notifier_send_test` (a test notification to every
device). Claude does not notify the owner through the notifier: reminders belong to the
service that owns the thing (the automations app, for example).

## The admin app's part

The admin app is installable (web app manifest, service worker at `/sw.js` with scope `/`) and
owns everything on the device:

1. **Asking:** a button on a notifications screen ("Allow notifications on this device"),
   never a prompt on start. On "allow": `pushManager.subscribe({ userVisibleOnly: true,
   applicationServerKey: pushPublicKey })`, then `registerPushDevice` with the subscription and
   a name the owner can change.
2. **Showing:** on `push`, the service worker shows the notification (`title`, `text` as the
   body, `tag` = `id`, the link in `data`) for every message, as `userVisibleOnly` requires.
   `silent` is the Notification API's `silent`; `actions` are its actions. A message with a
   `group` first closes what is still shown of the group (closing from code fires no
   `notificationclose`), then shows the new one under a tag of its own, `<group>#<count>`, the
   count one more than the highest among the group's shown notifications (worked out from what
   is shown, never kept in the worker's memory, which restarts; a reused tag would lose the
   `notificationclose` Chrome on Android reports).
3. **Opening:** on `notificationclick`, it focuses an open admin window and navigates it to the
   chosen action's link, or for a tap on the body to the notification's link, or opens a new
   one; without a link, the notifications screen.
4. **Sticky:** on `notificationclose` of a sticky notification (dismissed by the owner), it
   shows it again at once, silently, under a new tag, from the data it was shown with.
   **Withdrawing:** on a withdraw message (`kind` `withdraw`) it closes what is shown of the
   group; then, if nothing else of the app is still shown, it shows a silent, ordinary
   notification with the message's title and text (a tap opens the notifications screen).
5. **Keeping it current:** a service worker cannot call the admin API (no login there). On every
   start the app compares the browser's subscription with what it registered and calls
   `registerPushDevice` again when the endpoint changed (`pushsubscriptionchange`, a reinstall).
   Turning notifications off calls `unregisterPushDevice` and unsubscribes.
6. **The screens:** the devices (rename, remove, send a test), the settings (quiet hours) and the
   history (delete one, clear it); a notification's details show its `group` and `sticky`; a
   withdrawal is shown as one.
