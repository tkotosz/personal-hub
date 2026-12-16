# GraphQL conventions

Every service exposes a Federation v2 subgraph at `/graphql/admin` (full data and
mutations, reached only through gateway-admin, which checks the login) and, when it has
public data, one at `/graphql/public` (published read model only, reached through
gateway-public).
`make contract-verify` checks the rules marked ✓ automatically
(`contract/tools/src/conventions.ts`).

## Naming

- ✓ Field names are camelCase; enum values are UPPER_SNAKE.
- ✓ An `id` field is `ID!`. IDs are UUIDv7.
- Public types are projections with their own names (`PublicGreeting`), never the admin type
  with fields hidden.
- Types other services may extend carry `@key(fields: "id")`. Value types shared by several
  services (`PageInfo`, `UserError`) are marked `@shareable`.

## Reading

- Single item: `greeting(id: ID!): Greeting` (null when not found).
- ✓ Lists: `greetings(first: Int, after: String, …filters): GreetingConnection!` where the
  connection is `{ nodes: [Greeting!]!, pageInfo: PageInfo!, totalCount: Int! }` and
  `PageInfo` is `{ hasNextPage: Boolean!, endCursor: String }`.
- A type name ending in `Connection` is a paged list, nothing else (a link to an outside
  account is a `…Status`, for example `DriveStatus`).
- Cursors are opaque strings. `first` is capped by the service (default 20, at most 100).
- Soft-deleted items are left out of lists.

## Writing

- ✓ Mutation names are verbNoun: a lowercase verb, then a capitalised noun:
  `createGreeting`, `publishGreeting`, `syncActivities`, `revokeShare`, `renderVideo`. Any verb
  that says what the mutation does; the shape is checked, not a list of verbs.
- ✓ A mutation returns a non-null `…Payload` with the changed object and
  `userErrors: [UserError!]!`; `UserError` is `{ path: [String!], code: String!, message: String! }`.
  Expected problems (validation, not found, wrong state) are user errors; GraphQL errors
  are for bugs and outages.
- Inputs are one `input` argument for create/update; a single `id: ID!` otherwise.
- Long-running work returns a job id; progress arrives as `*.job.progress` / `*.job.done` events.
- ✓ The public schema has no mutations unless they are explicitly allowlisted
  (and then protected by Turnstile).

## Values

- `DateTime` scalar: UTC, ISO 8601 with milliseconds (`2026-11-24T16:32:05.719Z`).
- SI units (meters, seconds, degrees); frontends format them.
- No UI hints of any kind in the schema.

## Evolution

- Additive only. Old fields get `@deprecated(reason: …)` and are removed once no client uses them.
- The schema registry holds the line (docs/architecture.md, section 6): a breaking change (a
  type, field, argument or enum value removed, a type changed, a required argument added), or one
  that breaks a known operation (an MCP tool, a registered public operation), is refused before it
  goes live in production; removing a deprecated field is done on purpose with
  `bin/compose-schema --accept-breaking`. Every published version and its changes are kept there.
