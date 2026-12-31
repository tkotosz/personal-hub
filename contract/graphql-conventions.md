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

## Who is calling

gateway-admin tells the services which client a request comes from, in the
header `x-hub-client`, beside the owner's `Authorization: Bearer <OWNER_TOKEN>`. Each gateway
sets it itself on every subgraph request; a value sent by a client is dropped, never passed on. (On
gateway-admin's private entry, which only Admin MCP can call, Admin MCP names the agent; one that is
not listed here is refused.) The
proxy removes it from every request from outside, so the routes that go straight to a service can't
carry a forged one; login-check then names `admin-app` on the routes behind it.

- Values: `admin-app` (the admin app, through gateway-admin's `/graphql`), `claude`,
  `chatgpt`, `gemini` and `muse` (the agents, through Admin MCP and gateway-admin's private entry: which one
  follows from the client it logged in with, whatever program of the agent it is),
  `automations` (the automations app, which sends it with its owner-token calls,
  `--acts-for-owner`). gateway-public sends none.
- A service that checks callers' tokens (`--checks-tokens`) believes the header only on a request
  carrying the owner's token; a service token means that service, whatever the header says. A
  service that trusts the platform network, as the apps do, believes it as it believes the rest of
  the request: only the gateways and the automations app call admin subgraphs as the owner.
- A missing header means the owner, client unknown; on an event nobody is named then.
- A service puts who acted on the events it records (`events.md`, "Who did it").
- A mutation never takes the actor as an argument: who acted comes from this header, not from the
  caller's input.

## Evolution

- Additive only. Old fields get `@deprecated(reason: …)` and are removed once no client uses them.
- The schema registry holds the line (docs/architecture.md, section 6): a breaking change (a
  type, field, argument or enum value removed, a type changed, a required argument added), or one
  that breaks a known operation (an MCP tool, a registered public operation), is refused before it
  goes live in production; removing a deprecated field is done on purpose with
  `bin/compose-schema --accept-breaking`. Every published version and its changes are kept there.
