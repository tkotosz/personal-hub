# Events

Services announce changes as [CloudEvents 1.0](https://github.com/cloudevents/spec)
on the RabbitMQ topic exchange `events`.

## Envelope

```json
{
  "specversion": "1.0",
  "id": "01a20e66-dfbf-71d8-bb21-501f59c1aa55",
  "source": "hello",
  "type": "hello.greeting.published",
  "subject": "01a20e66-74dc-7c08-bbe1-507e47e85ecc",
  "time": "2026-11-24T16:32:32.703Z",
  "datacontenttype": "application/json",
  "data": { "id": "01a20e66-74dc-7c08-bbe1-507e47e85ecc" },
  "traceparent": "00-…-…-01",
  "correlationid": "01a20e66-dfaf-73fc-aac0-1c356901dff6",
  "actor": "owner"
}
```

- `type` is `service.entity.pastTenseAction` and is also the routing key.
- `subject` is the id of the entity the event is about.
- `data` is thin: ids and key fields only. Consumers that need more read it through the gateway.
  Two kinds of events are the exception, because their consumer is a platform service that
  knows no other service's API: a notification request carries the notification
  (`contract/notifications.md`), and a search document carries the document
  (`contract/search.md`).
- `actor` is who did it; see below.
- AMQP message: content type `application/cloudevents+json`, persistent, `message_id` = event id,
  header `traceparent` = the publishing span (consumers continue that trace).

### Who did it

`actor` names the one who did it, not the one who caused it: a render that Claude asked for is
requested by `claude` and finished by `system`. Events that led to one another share the trace.

| `actor` | When |
|---|---|
| `owner` | A request from the admin app |
| `claude`, `chatgpt`, `gemini` | A request of that agent, through Admin MCP |
| `automations` | A step of a rule, and what the automations app does itself |
| `system` | Work with no request behind it: a worker, a schedule, a command, a backup, a deploy |
| left out | A request that names no client: a webhook, a one-use upload link, a public link, another service |

In a request it comes from `x-hub-client` (`graphql-conventions.md`, "Who is calling"): `admin-app`
is `owner`, any other name is passed on as it is, so a new client needs no change in the services.
A service never guesses one. In PHP, `Actor` and `ActorExtension` of `tkotosz/personal-hub-sdk` do
this.

A service lists what it publishes and consumes in its labels (`labels.md`):
`personal-hub.events.publishes` and `personal-hub.events.consumes`.

## Producing

How a service gets its events onto the `events` exchange is up to the service. On the
exchange every event is plain CloudEvents JSON, with routing key = type and the
`traceparent` header. Publishers declare the `events` exchange (topic, durable) on connect.

## Consuming

- One durable queue per consumer, named after it, bound to the patterns it needs
  (for example `*.*.published`).
- Delivery is at least once: a publisher can resend after a crash. Consumers are idempotent;
  deduplicate by event `id` where a repeat would matter.
- Acknowledge only after the work is done.

## Event types

Every soft-deletable entity also has `.restored` (back within 30 days; `data` as for its
other events) and `.purged` (removed for good by the daily purge; `{ id }`).

| Type | When | `data` |
|---|---|---|
| `hello.greeting.created` | A greeting was created (draft) | `{ id }` |
| `hello.greeting.updated` | A greeting's text changed (not public until published again) | `{ id }` |
| `hello.greeting.published` | The public copy was written | `{ id }` |
| `hello.greeting.deleted` | Soft-deleted; the public copy was removed | `{ id }` |
| `hello.greeting.restored`, `.purged` | See above | `{ id }` |

### Events every service may publish

A service uses its own name as `<service>`. These are requests to platform services, not
changes of the service's own entities.

| Type | When | `data` |
|---|---|---|
| `<service>.notification.requested` | The service wants the owner notified | the notification (`contract/notifications.md`) |
| `<service>.searchDocument.updated` | A thing's search document is new or changed | the document (`contract/search.md`) |
| `<service>.searchDocument.deleted` | A thing is no longer to be found | `{ type, id }` |
| `<service>.searchReindex.completed` | The service has resent all its search documents | `{ reindexId, count }` |

### Platform services' events

| Type | When | `data` |
|---|---|---|
| `notifier.notification.sent` | At least one device accepted a notification | `{ id, source, dedupeKey }` |
| `notifier.notification.failed` | No device accepted it | `{ id, source, dedupeKey, status }` |
| `admin-mcp.tool.called` | An agent called a tool (the subject: the tool; `actor` says which agent) | `{ tool, outcome, status }`, `status` one of `SUCCEEDED`, `REFUSED`, `FAILED`; never the arguments |
| `backup.run.finished` | A backup ended (the subject: its name) | `{ status, bytes }`, `status` `FINISHED` or `FAILED` |
| `platform.deploy.finished` | A deploy of the platform ended (`bin/server-update`; the subject: the commit) | `{ commit, previous, status }`, `status` `FINISHED` or `FAILED` |
| `search.reindex.requested` | Services are asked to resend their search documents | `{ reindexId, services }` |

`admin-mcp`, `backup` and `platform` send theirs as they happen, not through an outbox: they have no
database, and an event the broker does not take is lost.
