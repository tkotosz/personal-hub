# personal-hub/sdk

What every PHP service of the platform shares and no maintained library provides:

- `GraphQL\Federation`, `GraphQL\Endpoint`, `GraphQL\Connection`: schema-first Federation v2
  subgraphs on webonyx/graphql-php with an explicit `Type.field` resolver map.
- `Events\*`: CloudEvents (cloudevents/sdk-php) on Symfony Messenger: `EventRecorder` puts
  events in the outbox inside the change's transaction, `ForwardToBroker` (in the worker)
  sends them to the `events` exchange, `CloudEventSerializer` keeps them plain CloudEvents JSON.
- `Purge\*`: soft-deleted data is purged after 30 days; a service implements `Purger` for its tables.
- `Http\CorrelationId`, `Logging\LogContext`: correlation ids and log fields.

Services require it as a Composer path package at `/sdk` (Compose mounts or copies it there).
