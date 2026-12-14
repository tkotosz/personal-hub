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
| `urgency` | `low`, `normal`, `high` | no, default `normal` | Sent as the Web Push `Urgency` header. `high` also goes through quiet hours. |
| `expiresAt` | DateTime | no | After this the notification is no longer worth sending (held by quiet hours, or devices offline): it is recorded as expired, not sent. Default: 24 hours after the request. |

Longer text is cut to the limit with `…`; a missing or invalid required field (or a `link` that
is not an admin link) is recorded as rejected with the reason, and nothing is sent. Nothing in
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

  `TTL` = the seconds until `expiresAt`.
- **Every device** gets every notification. A push service's 404 or 410 means the subscription
  is gone: the device is removed. Other failures are retried (three times, backing off) and then
  recorded as failed for that device.
- **Quiet hours:** a setting of the owner (default 22:00–07:00, `Europe/Budapest`; off when
  empty). A `low` or `normal` notification asked for in quiet hours is held and sent when they
  end, unless it expired; `high` is sent at once.
- **No device:** the notification is recorded (`NO_DEVICE`) and shows in the history; nothing
  else happens. **No email fallback:** platform alerts already reach the owner by email through
  Grafana; email for notifications can come later if a notification is missed in practice.
- **History** is kept 90 days, then removed. It is a log, not the owner's content: no soft
  delete, no restore.

## Events the notifier publishes

| Type | When | `data` |
|---|---|---|
| `notifier.notification.sent` | At least one device accepted it | `{ id, source, dedupeKey }` |
| `notifier.notification.failed` | No device accepted it (all failed, none registered, rejected, or expired) | `{ id, source, dedupeKey, status }` |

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
  "Sends a test notification to one device, or to all when deviceId is null."
  sendTestNotification(deviceId: ID): SendTestNotificationPayload!
  updateNotificationSettings(input: NotificationSettingsInput!): UpdateNotificationSettingsPayload!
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

enum NotificationStatus { QUEUED HELD SENT FAILED EXPIRED NO_DEVICE REJECTED DUPLICATE }
enum NotificationUrgency { LOW NORMAL HIGH }

type Notification @key(fields: "id") {
  id: ID!
  "The service that asked (the event's source)."
  source: String!
  dedupeKey: String!
  title: String!
  text: String
  link: String
  urgency: NotificationUrgency!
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
service that owns the thing (the matters app, for example).

## The admin app's part

The admin app is installable (web app manifest, service worker at `/sw.js` with scope `/`) and
owns everything on the device:

1. **Asking:** a button on a notifications screen ("Allow notifications on this device"),
   never a prompt on start. On "allow": `pushManager.subscribe({ userVisibleOnly: true,
   applicationServerKey: pushPublicKey })`, then `registerPushDevice` with the subscription and
   a name the owner can change.
2. **Showing:** on `push`, the service worker shows the notification (`title`, `text` as the
   body, `tag` = `id`, the link in `data`) for every message, as `userVisibleOnly` requires.
3. **Opening:** on `notificationclick`, it focuses an open admin window and navigates it to the
   link, or opens a new one; without a link, the notifications screen.
4. **Keeping it current:** a service worker cannot call the admin API (no login there). On every
   start the app compares the browser's subscription with what it registered and calls
   `registerPushDevice` again when the endpoint changed (`pushsubscriptionchange`, a reinstall).
   Turning notifications off calls `unregisterPushDevice` and unsubscribes.
5. **The screens:** the devices (rename, remove, send a test), the settings (quiet hours) and the
   history.
