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
  "correlationid": "01a20e66-dfaf-73fc-aac0-1c356901dff6"
}
```

- `type` is `service.entity.pastTenseAction` and is also the routing key.
- `subject` is the id of the entity the event is about.
- `data` is thin: ids and key fields only. Consumers that need more read it through the gateway.
- AMQP message: content type `application/cloudevents+json`, persistent, `message_id` = event id,
  header `traceparent` = the publishing span (consumers continue that trace).

## Producing

Dispatch the event to the service's `outbox` transport (stored in the service's database, in
the same transaction as the change). The service's worker (`<service>-worker`) sends it to
the `events` exchange: plain CloudEvents JSON, routing key = type, `traceparent` header.
Publishers declare the `events` exchange (topic, durable) on connect.

## Consuming

- One durable queue per consumer, named after it, bound to the patterns it needs
  (for example `*.*.published`).
- Delivery is at least once: a worker can resend after a crash. Consumers are idempotent;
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
