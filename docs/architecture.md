# personal-hub: architecture

> The source of truth for design decisions. Read it before working on any part of the
> repository. If a change deviates from it, update this document in the same change.

## 1. Goal

A small personal platform: private apps behind one login, plus public data where an app
wants it, run with Docker Compose on one server. Apps are added over time as independent
services; adding one changes no existing service.

### How the platform is put together

**The rule:** anything with its own build and toolchain has its own repository (services,
frontends, packages). **This repository is the composition:** configuration, the contract,
the end-to-end checks, and small glue without a build of its own (login-check, one
dependency-free script).

Three kinds of components:

1. **Platform infrastructure**, no business logic: proxy, Dex, PostgreSQL, RabbitMQ, the
   telemetry collector, the gateways, login-check, backup. Configured here; third-party images
   pinned.
2. **Services**: headless microservices that meet the contract. Each has its own repository,
   toolchain and tests, could run on its own, and knows nothing about where or how the hub runs it.
   Its repository publishes **versioned images** (a `vX.Y.Z` release); this repository installs them.
   - **Platform services** are capabilities the contract guarantees to every service, and the admin
     app, the platform's one client. Now: files (`tkotosz/personal-hub-files`), shares
     (`tkotosz/personal-hub-shares`), notifier (`tkotosz/personal-hub-notifier`,
     `contract/notifications.md`), search (`tkotosz/personal-hub-search`, with its engine,
     Meilisearch, `contract/search.md`), connections (`tkotosz/personal-hub-connections`,
     `contract/connections.md`), journal (`tkotosz/personal-hub-journal`), schemas
     (`tkotosz/personal-hub-schemas`, the schema registry, section 6), the admin app
     (`tkotosz/personal-hub-admin`). The end-to-end checks always run them: whatever the contract
     promises, they test.
   - **Apps** are optional and independent (activities, media, wornways and more). They use platform
     services through the contract (files' API, `tkotosz/personal-hub-flysystem` for PHP) and declare
     grants with labels. In
     `services/<name>.yaml` their containers have the profiles `apps` and `<name>`: production runs
     them all (`COMPOSE_PROFILES=apps`), a local platform only the ones switched on
     (`make up service=<name>`, `bin/app`).

**This repository decides what runs.** `versions.env` has every service's version, one line each;
`services/<name>.yaml` describes one service (containers, settings, labels, volumes);
`bin/services` (run by `make up` and every deploy) makes its database, broker user, tokens and
secrets, kept in `var/services/<name>.env`. Everything is one Compose project. Updating a service is
a release in its repository, its line in `versions.env` here by pull request, then the Deploy action,
which brings production to what `main` says (docs/operations.md, "Deploying"). What an image has to
offer: `contract/image.md`.

`make dev service=<name>` builds the checkout beside this repository (`checkout=<folder>`: another one)
and runs it in place of the published version in the local platform (same network, same settings); the
checks here then run against it. `make dev-stop service=<name>` goes back.

**Packages** (`tkotosz/personal-hub-sdk`, `graphql-federation`, `cloudevents-outbox`,
`personal-hub-flysystem`) have their own repositories and are released to Packagist; services
take them from Packagist, never from local folders.

## 2. Principles

1. **Services are headless.** They offer a GraphQL API and events, nothing else: no HTML, no
   UI hints, no login code.
2. **Every UI is a replaceable client.** Frontends talk to the gateways only and can be
   rebuilt without touching services.
3. **Each service owns its data.** No service reads another's database. Cross-service reads
   go through GraphQL federation; local copies are kept in sync by events.
4. **Login is checked once, at the door.** The doors to private data (gateway-admin for
   the apps, admin-mcp for the agents) and login-check (for the file and thumbnail routes) check the login
   token; services sit on the internal network with no route from outside and trust their
   callers. Where it matters which caller it is (files, shares), callers prove it with a
   token the platform made (section 5, "Callers of the platform's services").
5. **Public and private data are separated structurally**, not by filtering (section 9).
6. **The contract is language-agnostic:** GraphQL, CloudEvents and a few HTTP endpoints.
   PHP with Symfony is the default; any language that meets the contract works.
7. **Everything runs locally** with `make up`; every external dependency has a local
   stand-in, chosen by environment variables.
8. **One clear job per component. No magic.**

## 3. System overview

```
 browser ──► proxy (Traefik: HTTPS, routing)
 agents  ──►   │
               ├─ admin.<domain>            ──► admin (nginx: the admin app's files)
               ├─ admin.<domain>/graphql    ──► gateway-admin ── checks the login token
               ├─ admin.<domain>/mcp        ──► admin-mcp ── checks the login token; curated
               │                                 tools, reviewed operations through
               │                                 gateway-admin's private entry
               ├─ admin.<domain>/files/…    ──► login-check, then files (the bytes)
               ├─ admin.<domain>/thumbnails/… ► login-check, then photos (small pictures)
               ├─ auth.<domain>             ──► identity (Dex: login page, signs tokens)
               ├─ share.<domain>/<token>    ──► shares ── public links to private files,
               │                                 no login; reads them from files
               ├─ share.<domain>/trip/<address>[/day/<number>] ──► admin (nginx, a port of its own) ── the
               │                                 page of a shared trip, no login; it asks the next one
               ├─ share.<domain>/trip/<address>/data, …/photos/<name>[/clip], …/sights, …/files/<name> ──► trips
               │                                 ── what a guest of a shared trip gets, no login
               ├─ <domain>                  ──► site ── the owner's public site, no login
               ├─ <domain>/graphql          ──► gateway-public ── the same as api.<domain>/graphql
               ├─ <domain>/pictures/…       ──► trips ── pictures and clips of the adventures on the site
               ├─ api.<domain>/graphql      ──► gateway-public ── registered queries only
               ├─ api.<domain>/mcp          ──► gateway-public ── public MCP tools, no login
               ├─ api.<domain>/uploads/<token> ──► files ── one-use upload into inbox/,
               │                                 the token (made by the owner) is the credential
               └─ api.<domain>/hooks/<name> ──► the service an outside service pushes to,
                                                 POST only; the sender's signature is checked
                                                   │
 internal network only ────────────────────────────┼──────────────────────────────
                                                   ▼
          services (each from its own repository): /graphql/admin, /graphql/public
                          │                    │
                    database (PostgreSQL)   message-broker (RabbitMQ)
                    one database per service   the events exchange

 telemetry-collector (Alloy) gathers logs, metrics and traces from every container
 and sends them to Grafana (local: the grafana container; production: Grafana Cloud).
```

## 4. Containers

Containers are named after their job; the tool behind each is in the comment in
`compose.yaml` or `services/<name>.yaml`. Profiles: `local` for local stand-ins of external services, `tools` for
one-off containers that never start with `make up`.

| Container | Tool | Job |
|---|---|---|
| proxy | Traefik | HTTPS and routing by address. Only containers with Traefik labels are reachable. |
| database | PostgreSQL 18 with PostGIS and pgvector (`infra/database`) | One database and one role per service, created by `infra/database/init.sh` and `bin/add-service`; a role can connect only to its own database. Extensions only where a service asks, made by the superuser (`bin/add-extensions`: `unaccent`, `pg_trgm`, `postgis`, `vector`). |
| message-broker | RabbitMQ | The `events` topic exchange. Management UI on localhost only. |
| identity | Dex | OpenID Connect provider: login page, signed tokens. |
| gateway-admin | Hive Gateway | The one door to private data: checks the login token, then runs the query across the services' admin subgraphs. |
| admin-mcp | Admin MCP (PHP, Turnout, the official MCP SDK; its own repository, pinned image) | The agents' door: an MCP server with curated tools, running reviewed operations through gateway-admin's private entry (section 5, "Agents"). |
| gateway-public | Hive Gateway with its MCP plugin | Public data without login: registered operations only, introspection off, depth and cost limits; also the public MCP server at `/mcp` (section 6); the proxy rate-limits both. |
| login-check | Node (no dependencies) | The door for requests that need the login and are not GraphQL (the file route and the thumbnail route): the proxy asks it first; it checks the login token as gateway-admin does and passes the request on with the owner's token. No route of its own. |
| admin | nginx (image of `personal-hub-admin`, pinned) | Serves the admin app's built files and, on a port of its own, the public page of a shared trip. |
| site | image of `personal-hub-site`, pinned | The owner's public site at the bare domain: the app's built files, and a small Node server that puts titles and previews into its pages. Without a login, a database or settings of its own; it knows only what gateway-public answers. Runs with the apps. |
| files, files-migrate, files-worker | image of `personal-hub-files`, pinned | A platform service: the platform's files in the owner's Google Drive (a local folder locally); the HTTP API for the bytes, GraphQL for the list (`contract/files.md`). |
| shares, shares-migrate, shares-worker | image of `personal-hub-shares`, pinned | A platform service: public links to private files, the only public route to them (`share.<domain>/<token>`). |
| notifier, notifier-migrate, notifier-worker | image of `personal-hub-notifier`, pinned | A platform service: notifications to the owner's devices as Web Push (`contract/notifications.md`); services ask with a `<service>.notification.requested` event, the worker delivers. |
| `<app>`, `<app>-migrate`, `<app>-worker` | one image per app, from its repository's `compose.yaml` | The app's HTTP API; its migrations, run once before it starts; its worker, if it has background work (scheduled jobs, consuming events). Platform services follow the same pattern. |
| notifier, notifier-migrate, notifier-worker | image of `personal-hub-notifier`, pinned | A platform service: notifications to the owner's devices as Web Push, asked for with an event (`contract/notifications.md`). |
| schemas, schemas-migrate | image of `personal-hub-schemas`, pinned | A platform service: the schema registry (section 6). Checks every composition before it goes live and keeps every published version of the APIs; its HTTP API takes the owner's token only, its admin subgraph is the history. |
| connections, connections-migrate, connections-worker | image of `personal-hub-connections`, pinned | A platform service: the outside credentials services need (`contract/connections.md`); the owner connects accounts and grants them to services, a service asks for its current token with its `SERVICE_TOKEN`; reads the catalog of the services' `connections.yaml` files. |
| search, search-migrate, search-worker, search-engine | image of `personal-hub-search`, pinned; the engine's image pinned | A platform service: one search across every service's things, by words and by meaning, fed by search documents sent as events (`contract/search.md`); it asks the brain's embedder for the meaning (`contract/embedder.md`) and searches by words alone while that is down; the engine on the platform network only, its index in a cache volume. |
| journal, journal-migrate, journal-worker | image of `personal-hub-journal`, pinned | A platform service: every event of the platform, kept for 30 days (routine ones for a day) without its content, with the services that received it (from `var/catalog/services.json`); how each service is, from Grafana's alerts (section 11). Announces nothing; its worker sends no traces, as it handles every event. |
| telemetry-collector | Grafana Alloy | Collects logs (container output), metrics (`/metrics`) and traces (OTLP). |
| grafana (`local`) | otel-lgtm | Local stand-in for Grafana Cloud: Grafana, Loki, Tempo, Mimir. Dashboards and alert rules are code in `infra/grafana/`. |
| contract-tools (`tools`) | Node | Composes the supergraphs and checks services against the contract. |
| backup (production) | PostgreSQL tools, age, rclone | Nightly: every database and the settings files, encrypted, to an R2 bucket (docs/operations.md). |
| e2e (`tools`) | Playwright | The browser end-to-end check. |

## 5. Login

The admin app runs in the browser, so its GraphQL calls come from the internet. The login
check sits where they enter, in gateway-admin, and nowhere else.

1. The app logs in through Dex with the Authorization Code flow and PKCE (a public client:
   no secret) and asks for `offline_access`, which gives a refresh token.
2. The access token lives about an hour. The app keeps it in the tab's sessionStorage (gone
   when the tab closes, never in localStorage) and renews it with the refresh token before
   it expires.
3. Dex keeps a login session (its experimental sessions feature, `DEX_SESSIONS_ENABLED`): an
   encrypted cookie, valid 30 days at most and 7 days without use, shared by all the
   platform's apps. A tab without tokens first asks Dex silently (`prompt=none`); with a
   session it gets tokens without a screen, otherwise it shows "Log in". "Log out" ends the
   Dex session too (Dex's logout endpoint), so no tab logs in silently afterwards.
4. Every GraphQL call sends `Authorization: Bearer <token>` to `/graphql` on the app's own
   address. The proxy routes that path straight to gateway-admin, so app and API share one
   origin (no CORS) and no frontend container forwards API calls.
5. gateway-admin verifies the token: signature with Dex's public keys, issuer, expiry,
   audience in its list of allowed apps (`ALLOWED_APPS`; each app is a client in Dex), and
   `email` equal to the one allowed address with `email_verified` true. Anything else is
   refused (400 for a malformed token, 401, or 403).
6. Services have no login code. They are on the internal Docker network only, with no
   proxy route, so the gateways are the only way in. The exceptions for the owner are there because
   bytes do not belong in GraphQL: the file route (`admin.<domain>/files/…`, `/ids/…`) and the
   thumbnail route of photos (`admin.<domain>/thumbnails/<id>.webp`, only `GET`; the browser loads
   each picture when it is scrolled to, and keeps it), both behind login-check (below), and files'
   one-use uploads (`api.<domain>/uploads/<token>`): the owner makes
   the URL through GraphQL (`createUploadUrl`), files checks its token itself, and the file
   lands in the owner's `inbox/` folder (`contract/files.md`, "Uploads"). That is how a file
   attached to a chat with Claude reaches the hub: Claude's code sandbox sends it there.
   The other exception is an outside service that pushes to the hub (a webhook): the service
   it pushes to declares its own route with labels, `api.<domain>/hooks/<name>`, POST only and
   rate-limited by the proxy. Every request must carry the sender's signature (for example an
   OpenID Connect token for a set audience), which the service checks before anything else and
   answers 401 without; it keeps what the push names and does the work later, in its worker.
7. gateway-public needs no login: it runs registered operations only, and its MCP server
   (`api.<domain>/mcp`) the public tools only.

Locally Dex has one static user (password generated by `make setup`, kept in `.env`), and a
second one that may log in but is not the allowed account, for the end-to-end check.
Production adds Google as a Dex connector once the platform has its domain.

### Callers of the platform's services

The platform's own services (files, shares) act differently for different callers:
a service may read and write its own folder of files and the folders granted to it, the owner
everything. Callers say who they are with `Authorization: Bearer <caller>.<signature>`, the
signature an HMAC of the caller's name with the platform's `SERVICE_TOKEN_SECRET`
(`contract/files.md`):

- **A service:** its `SERVICE_TOKEN`, which `bin/services` writes into its settings
  (`bin/service-token <name>` prints it again).
- **The owner:** `OWNER_TOKEN` (in `.env`, made from the secret by `bin/setup`). No browser
  ever holds it: gateway-admin sends it on every subgraph request (Admin MCP's through its
  private entry too), after the login check; login-check puts it on requests through the routes behind it in place of the login
  token.
- A service that checks callers gets the secret too (`bin/services`);
  nothing is stored, and a new secret replaces every token.
- **Acting for the owner:** the automations app runs rules the owner wrote, calling the
  services' tool operations on their admin subgraphs as the owner. It gets
  `OWNER_TOKEN` with `bin/add-service … --acts-for-owner` and sends it as gateway-admin does. It
  is the only app that does; any other gets its own `SERVICE_TOKEN` only.
- **Which client:** gateway-admin adds `x-hub-client` (`admin-app` on `/graphql`, the agent's name on
  Admin MCP's private entry; `automations` from the automations app) to requests carrying the owner's
  token, login-check on the routes behind it; the proxy removes it from every request from outside. See
  "Who is calling" in `contract/graphql-conventions.md`. Services put it on their events as `actor`.

### login-check

The proxy asks login-check before passing on a request of a route that needs the login and
is not GraphQL (Traefik's forward auth: the `login-check` middleware, defined on the admin
container). It checks the token exactly as gateway-admin does (signature, issuer, expiry,
audience in its `ALLOWED_APPS`, the allowed verified email) and answers 401, 403, or 200 with
`Authorization: Bearer <OWNER_TOKEN>` and `X-Hub-Client: admin-app`, which the proxy puts on the
request, the first in place of the login token. Only routes behind it may be added on the admin address, and only for bytes:
files' route, and the thumbnails of photos.

### Agents

Four agents reach the private data as the owner: Claude (its apps' custom connector, and Claude
Code), ChatGPT (its app, and Codex), Gemini (its app, and Antigravity) and Muse (Meta's app). They come
through Admin MCP (`admin-mcp`, repository personal-hub-admin-mcp, run from a pinned image) at
`admin.<domain>/mcp` (beside the admin app's `/graphql`), an MCP server following the MCP
authorization specification:

1. A request without a valid token gets 401 with `WWW-Authenticate: Bearer
   resource_metadata=…`. The protected resource metadata
   (`/.well-known/oauth-protected-resource/mcp`) names Dex as the authorization server; the
   client reads Dex's OpenID discovery document.
2. The client logs in through Dex as its agent's public client, `claude`, `chatgpt`, `gemini` or `muse` (no
   secret, PKCE; an agent's other programs come through the same login), asking for
   `offline_access`; Dex shows its "Grant access" screen once per connection, as MCP clients
   ask with `prompt=consent`. Dex has no dynamic client registration, so the connector is set
   up with the client id.
3. admin-mcp checks the token itself (signature with Dex's keys, issuer, lifetime, the allowed
   verified email) and accepts only the audiences in `MCP_CLIENTS`: Dex names the
   client there, not the MCP URL, and so the audience says which agent is calling. It checks every request, the tool list included, so another
   account never sees it. An agent's token is refused at gateway-admin's `/graphql` (its
   audiences are the apps'), and an app's token at admin-mcp.
4. Its tools are curated in its repository: each is a use case over one or more reviewed
   GraphQL operations, with typed inputs and results. It runs them only through gateway-admin's
   **private entry** (`/internal/admin-mcp/graphql`, no proxy route, docs/admin-mcp-gateway.md):
   a request there carries Admin MCP's credential (`ADMIN_MCP_SECRET`) and the ID of an
   operation in the manifest, never GraphQL text, and the agent's name; the gateway runs that
   operation as the owner and passes the name on as `x-hub-client`. The proxy routes only `/mcp` and the metadata to admin-mcp.

Every agent gets the same tools and may do the same; each has a mind of its own in the brain,
beside the owner's, and no agent can read or change another one's (the brain's README, "Who reaches
which mind").

**The manifest** (`var/admin-mcp/manifest.json`) lists the operations of the tools named in
`platform/admin-mcp/tools`. `bin/compose-schema` writes it after each composition with the
pinned image's own `bin/manifest`, leaving out a tool the composed admin API cannot answer (a
service not running); gateway-admin and admin-mcp read it again when it changes. The schema
registry checks the manifest's operations with every composition, so a change that would break
one is refused in production.

The services' admin tool files (`contract/mcp-tools.md`) are not the agents' tools: they are the
automations app's steps. A workflow an agent should do gets a curated tool in Admin MCP.

## 6. GraphQL and the gateways

- Every service is a Federation v2 subgraph. `/graphql/admin` has the full data and the
  mutations; `/graphql/public`, when the service has public data, has the published read
  model only.
- A service announces its subgraphs with labels on its main container:
  `personal-hub.subgraph=<name>`, `personal-hub.subgraph.admin=<url>` and, with public data,
  `personal-hub.subgraph.public=<url>`. `bin/compose-schema` (`make compose-schema` locally;
  every deploy on the server) lists the labelled running containers, fetches each subgraph's
  SDL, composes the admin and public supergraphs and writes them to `var/supergraph/`
  (git-ignored), with `*.schema.graphql` beside them: the API as clients see it. If
  composition fails, nothing is written.
- The gateways read `var/supergraph/` (mounted as a folder) and re-read it every 10 seconds,
  so a new schema is live without a restart. Until something has been composed they serve a
  placeholder (`platform/gateways/no-services.graphql`).
- **The schema registry** (the `schemas` platform service) decides what goes live. Before
  `bin/compose-schema` writes anything it sends the composition there as a candidate: each
  variant's API schema and subgraphs, and the known operations (the services' MCP tool files,
  the registered public operations, and any Admin MCP operation manifest). The registry compares it with the live version of each API
  (graphql-php's breaking-change finder) and validates the known operations against it. A
  breaking change, or a known operation it would break, refuses the candidate in production, and
  then nothing is written, as when composition fails; what passes is published there as the APIs'
  next version, with its changes and the services that changed. Breaking changes go live only on
  purpose: `bin/compose-schema --accept-breaking` (a field removed after its deprecation, a service
  taken away). Locally they are accepted and printed, since apps come and go
  (`SCHEMA_BREAKING_CHANGES` in compose.yaml; `refuse` in compose.production.yaml). The gateways
  never ask the registry: they read `var/supergraph/`, so a registry that is down never takes the
  API down (`--without-registry` composes without it).
- **Before a deploy**, `bin/check-deploy <commit>` reads the schemas and tool files of the services
  whose version changes out of their images, composes them with the live subgraphs of the others and
  has the registry check them all together, without publishing: a refusal stops the deploy before anything starts. Every check is kept in the
  registry, refused ones too; the history is on its admin subgraph (`schemaVersions`,
  `schemaChecks`).
- `make contract-verify` checks every running service against the contract.
- Public operations are registered as files in `platform/gateways/public/operations/`; a
  client sends the sha256 of the file's bytes as `documentId`. In production anything else
  is refused and introspection is off (`make public-gateway-check` tries that on a gateway of its
  own). Locally gateway-public also accepts query text and
  introspection (`PUBLIC_API_OPEN`), so new public queries can be written with a GraphQL
  client against `api.localhost` before they are saved as files. An id it does not know has the
  folder read again, at most every 5 seconds: a deploy may start a client's new version first.
- **The site's saved queries** are files of its image; `bin/site-queries <version>` brings them here as
  `site-<name>.graphql` in the pull request that changes its version, and leaves those they replace for
  one version (`….before.graphql`), for browser tabs still open with it. The site asks them on its own
  address, `<domain>/graphql`, a route to gateway-public with a limit of its own: no question across
  addresses, a strict Content-Security-Policy.
- **Every saved query is tried** in a pull request's checks on the public schemas of the images in
  `versions.env`, composed (`bin/check-public-queries`). The check before a deploy knows only the
  queries of the version before.
- **How long an answer may be kept:** a saved query asked by GET (`?documentId=…&variables=…`) and
  answered without errors says `Cache-Control: public, max-age=60`, everything else `no-store`. The
  proxy compresses the public API's text answers with its middleware `compress`
  (`infra/proxy/middlewares.yaml`), which any route may name as `compress@file`.
- **An error of the public API tells nothing internal:** whatever a service answers when it fails, or that it is
  down, is "Unexpected error." with the field's path, without the service's name, code, words, status or headers.
  Only the gateway's own errors (query text, a missing variable, the cost) say what is wrong.
  The one about the cost is in no log, and the service whose field it names was not asked: only the answer has it.
- **Admin MCP's private entry** ([admin-mcp-gateway.md](admin-mcp-gateway.md)) is gateway-admin's
  `/internal/admin-mcp/graphql`: Admin MCP's own credential and an operation ID from the manifest,
  run as the owner over the same admin supergraph. Traefik routes only the browser `/graphql`
  path to gateway-admin, so the entry is reachable on the internal network only.
- **The public MCP server** is gateway-public's MCP plugin at `api.<domain>/mcp`: no login,
  for anyone's assistant. Its tools are the services' public tool files
  (`/mcp-tools/public.graphql`, collected into `var/mcp-tools/public/`), marked `@mcpTool` as
  the services' admin tool files are, checked against the composed public API at start (so
  `bin/compose-schema` restarts gateway-public when that API or the files changed). Whatever
  the public API offers can be a tool (a query reads, a mutation writes); the public API has no
  mutation yet (section 9). Over the public supergraph only, no tool can reach private data.
  `/mcp` speaks MCP, not GraphQL: a client there cannot send a query of its own, so the
  registered-operations rule makes an exception for `/mcp` and the tool operations run in
  production too (without it every tool call answers `PersistedQueryOnly`). No login hints
  (`WWW-Authenticate`, protected resource metadata): there is nothing to log in to.
- Naming, lists, mutations and payloads follow `contract/graphql-conventions.md`.

## 7. The service contract

What every service provides (checked by `make contract-verify` where marked ✓):

1. ✓ **Admin GraphQL** at `/graphql/admin`: full data and mutations; a federation subgraph.
2. ✓ **Public GraphQL** at `/graphql/public`, optional: published read model only, separate
   types; a federation subgraph.
3. ✓ **Events:** CloudEvents on the `events` exchange; consumers are idempotent
   (`contract/events.md`). What a service publishes and consumes is in its labels
   (`contract/labels.md`); `make contract-verify` checks them, consumed patterns against the
   broker's bindings.
4. ✓ `GET /health`: liveness and dependency status.
5. ✓ `GET /metrics`: Prometheus text, metric names `<service>_…`.
6. **Logs:** JSON to stdout with `service`, `level`, `correlationId`, `traceId`.
7. **Tracing:** OpenTelemetry context passed on through HTTP and message headers. `/health` and
   `/metrics` are not traced (a PHP service: `OTEL_PHP_EXCLUDED_URLS`).
8. **Migrations:** a one-off `<service>-migrate` container runs them before the service
   starts.
9. **No login code** (section 5).
10. ✓ **Temporary files:** `/tmp` is a `tmpfs` for small scratch work; larger or reused files
    (downloaded inputs, caches) go to the service's own named volume, `<service>-cache`, which
    may be emptied at any time and is never backed up; what must last goes to files (bytes,
    `contract/files.md`) or the service's database. Another writable volume is listed in the
    label `personal-hub.writable-volumes` on the main container (a documented exception: a Turnout
    service's `<service>-traces`, its kept failed runs (`docs/operations.md`, "Failed runs");
    files' local stand-in data). `make contract-verify` checks every running container.
11. ✓ **MCP tools,** optional: the service's own tool files, served and announced as
    `contract/mcp-tools.md` says.
12. **Notifications,** optional: a service reaches the owner only by publishing
    `<service>.notification.requested` (`contract/notifications.md`), never with a channel of
    its own.
13. **Search documents,** optional: a service with things worth finding publishes their
    search documents and answers `search.reindex.requested` (`contract/search.md`).
14. ✓ **Outside credentials,** optional: a service that calls an outside service (Strava, an
    API with a key) says what it needs in its `connections.yaml` and asks connections for the
    credential when it calls (`contract/connections.md`); it keeps no outside credential itself,
    in its database or its env file, and never logs one.

What a PHP service needs and no maintained library offers comes from three packages:
`tkotosz/graphql-federation` (a schema-first Federation v2 subgraph with an explicit resolver
map), `tkotosz/cloudevents-outbox` (CloudEvents through the transactional outbox, with a Symfony
Messenger adapter and the trace context), and `tkotosz/personal-hub-sdk` (the platform's
conventions: list paging, purging soft-deleted data, the correlation id, who did it, log fields). Each
works without Symfony, so a service built with another framework (Turnout) uses them too;
`tkotosz/personal-hub-hello`, an example that no longer runs in the hub, shows the Symfony wiring.
A service in another language meets the contract with its own code: the wornways service (Node and
TypeScript, its database as the job queue, CloudEvents from an outbox table) is one.

## 8. Adding a service

1. **A service meeting the contract** (section 7) in its own repository, which publishes its image
   (`contract/image.md`) and knows nothing of what follows.
2. **Its description here:** `services/<name>.yaml` (copy `services/health.yaml`), listed in
   `compose.yaml`, with `-migrate` and `-worker` containers (`-migrate` runs after the database and
   the message broker are up: it also declares the service's exchange); its version in
   `versions.env`. `make up service=<name>` locally and the deploy in production then make its database
   role and database, its RabbitMQ user (allowed the `events` exchange and queues named `<name>` or
   `<name>.*`) and its `SERVICE_TOKEN` (section 5), once, into `var/services/<name>.env`
   (`bin/services`; a secret only this service needs is a line of its own there). A service without a
   database and secrets has no `env_file` in its description, and gets none of these.
3. **Labels on its main container** (every label: `contract/labels.md`):
   `personal-hub.subgraph*` (section 6) for the gateways, `personal-hub.metrics=<port>` for
   the collector, `personal-hub.mcp-tools` when it serves tool files, and, when it uses
   folders of files other than its own, `personal-hub.files.read` /
   `personal-hub.files.write` (`contract/files.md`); `personal-hub.events.publishes` /
   `personal-hub.events.consumes` for its events, `personal-hub.external` for the outside
   services it talks to, `personal-hub.description` for one line about it. `bin/diagram` draws
   the platform from these labels, and `make contract-verify` checks them. Logs and traces need
   nothing: the collector reads every container on the platform's network.
4. `make compose-schema` locally; on the server the deploy composes, after the new schema was
   checked (`bin/check-deploy`, section 6), so a breaking change stops it before it starts.
5. **Its tool operations** (automations steps, public tools) in its own repository
   (`contract/mcp-tools.md`), Claude's curated tools for it in Admin MCP, and **its screens
   in the admin app** (`personal-hub-admin`; services have no UI of their own) with a fresh
   schema snapshot there, in the same change. Another
   client, such as a separate frontend or a native app, is its own repository too: it gets its
   own client in Dex, added to `ALLOWED_APPS`, and for a browser app a route announced with
   labels sending `/graphql` on its address to gateway-admin.

A **platform service** is added the same way, but without the profiles, with its name in the first list
of `bin/services`, its guaranteed API in the contract, and its checks in the end-to-end checks here.

## 9. Public and private data

1. **Separate schemas and types.** A public type is a projection (`PublicGreeting`), not the
   admin type with fields hidden; a field not in the public type cannot leak.
2. **A public read model.** Public resolvers read only tables written on publish.
3. **Network separation.** gateway-admin and admin-mcp need a login; gateway-public runs
   registered operations and public MCP tools only; services have no route from outside but
   files' two routes, signed webhooks on `api.<domain>/hooks/`, shares' and trips' for guests
   (section 12), and the pictures and clips of adventures the owner put on the site.
4. **No public writes yet, but not locked out.** The public API has no mutation today. (The
   one-use uploads on `api.<domain>/uploads/` are not one: only a URL the owner made in the last
   15 minutes is accepted.) The
   first public write gets its own plan: abuse protection (a registered operation, rate limits,
   a captcha or a token from a page) and where the input goes (a submissions area, never
   straight into private data). The public MCP server would then offer it as a writing tool.

## 10. Conventions

| Topic | Convention |
|---|---|
| IDs | UUIDv7, exposed as GraphQL `ID` |
| Lists | `things(first, after)` → `{ nodes, pageInfo { hasNextPage, endCursor }, totalCount }` |
| Mutations | verbNoun (`createThing`), returning `{ thing, userErrors }` |
| Events | CloudEvents, type `service.entity.pastTenseAction`, thin payload (ids); notification requests and search documents carry their content (`contract/events.md`) |
| Links into the admin app | a path starting with `/`, the admin app's own route (`/videos/<id>`); notifications and search results use them |
| Deletes | soft delete, restorable for 30 days, then purged; `*.deleted`, `*.restored`, `*.purged` events |
| Time | UTC, ISO 8601 |
| Units | SI in the API; frontends format |
| Schema evolution | additive only; `@deprecated` before removal; the schema registry refuses anything else unless accepted (section 6) |

## 11. Observability

- Alloy collects the logs of every container on the platform's network, scrapes the
  `/metrics` of every container labelled `personal-hub.metrics=<port>`, and receives OTLP
  traces; it sends everything as OTLP to `OTLP_ENDPOINT`.
- One trace covers a request from the browser (the admin app starts it with a
  `traceparent`) through gateway-admin and the service to the worker's publish to the
  broker.
- **What is not sent,** to stay within Grafana Cloud's free tier (10,000 series with one data point a
  minute each, 50 GB of traces a month, everything kept for 14 days): traces of health checks and
  scrapes (each service's settings), database queries that belong to no run and no request, unless
  they failed, and the gateways' and the message broker's measurements nobody looks at (both in
  `infra/telemetry-collector/config.alloy`). A dashboard or alert that needs one of those has to
  take it off that list first.
- Dashboards (platform overview, one service dashboard with a service picker) and alert
  rules (container not answering, service gone, nothing measured, outbox not draining for a
  service that has one, failed messages, something broke, backup missing, a failing connection,
  and activities' own) are code in `infra/grafana/`; the local Grafana loads them at start.
- **How each service is** follows from those alerts and nothing else: each rule's labels say which
  `service` it is about and how bad it is (`severity`: `page`, it fails; `attention`, it works and
  something needs the owner), and `blinds: all` marks the one that leaves everything unknown. The
  journal reads them from Grafana once a minute, keeps each problem from start to end, and answers
  `serviceStates` for the admin app. No answer from Grafana for 10 minutes means unknown, never
  all right. A new kind of problem is a new rule.

## 12. Security

- One allowed account; login checked by gateway-admin, admin-mcp and login-check (section 5).
- The owner's token (`OWNER_TOKEN`) never reaches a browser; services prove who they are with
  their `SERVICE_TOKEN`; a new `SERVICE_TOKEN_SECRET` replaces every token.
- The agents act as the owner, with Admin MCP's curated tools only, which run only the manifest's
  operations. Cutting one off: remove the connector in its app; take it out of `MCP_CLIENTS` (its
  tokens are refused at once) and its client out of Dex (its refresh tokens stop working). All of
  them: stop admin-mcp; a new `ADMIN_MCP_SECRET` shuts its gateway entry.
- Services, database, broker and collector have no proxy route (except files' route and the thumbnail route of
  photos, both behind login-check, shares' public links, what trips gives the guests of a shared trip and the pictures and clips of
  the adventures on the site); the broker's management UI
  and Traefik's dashboard are on localhost only.
- The admin app sends a strict Content-Security-Policy and the usual security headers. Neither it nor
  the login server's pages can be shown in another page's frame. No service sets a cookie for the
  whole domain: a page on another of its addresses must have nothing to read.
- The files service has full access to the owner's Google Drive (so it sees what the owner adds
  to its folder by hand) but works only inside its own folder (`personal-hub/`): it refuses any
  other Drive object before calling Drive (contract/files.md).
- **Public links** (shares, `share.<domain>/<token>`) are the one way to private files
  without a login: only the owner, or a service for a file it may read itself, makes one; a
  token is 22 random characters (the proxy passes nothing else on to shares), each link
  expires (30 days by default) or is revoked in the admin app; unknown, expired and revoked
  links all answer 404, with `noindex`. HTML, SVG and XML are only ever downloaded, with one
  exception: the owner can make a link to an HTML file a **page** (`asPage`, chosen per link; no
  service and no automation can). A page runs its own inline styles and scripts and shows pictures and embedded
  pages (maps), but its Content-Security-Policy lets it make no requests, send no forms and be
  embedded nowhere. It has no `sandbox`, because that also holds for what is embedded and leaves
  maps blank; so a page has the origin `share.<domain>`, where nothing is stored. A link can move
  to a new version of its file (`updateShare`): the same address, a page only to other HTML.
- **Shared trips** (trips, `share.<domain>/trip/<address>`) are the other thing to open without a login.
  Only the owner shares one; its address is 22 random characters too. A guest gets a stored copy made
  of named fields, never what the services say at that moment, and only the pictures, clips and GPX files that are in it. Until the trip is over that is its plan. The
  proxy passes on the copy, those and the page's own files alone, and of clips, which can be held open, only a few at
  once to one visitor; the page holds nothing of the
  admin app and may ask nothing but them and the map's tiles. When sharing ends the copy is deleted, and its address
  answers 404 as one that never was.
- **The site** (`<domain>`) is public and knows nothing private: it asks gateway-public's saved queries only, whose
  answers come from tables each service wrote for the public (section 9). Its pictures and clips have random names,
  and one that was taken off answers 404. The proxy keeps `/health` and `/metrics` inside. Until the owner opens it
  to search engines, every route of its address has the proxy's middleware `noindex` (`bin/check-composition`
  sees to it; operations.md, "The site").
- Secrets come from runtime environment variables only: never in git, images or build
  arguments. `bin/setup` generates them into `.env`; a gitleaks pre-commit hook scans every
  commit.
- Image and package versions are pinned exactly.

## 13. Local and production

| Production | Local |
|---|---|
| One server running `compose.yaml` with `compose.production.yaml` on top, without the `local` profile | this machine, `compose.yaml` only |
| `<name>.<domain>` addresses and the site at `<domain>` (locally `site.localhost`), one wildcard certificate from Let's Encrypt (Cloudflare DNS challenge) | `*.localhost`, mkcert certificates (`bin/setup`) |
| Google login through Dex; a password login only for emergencies (`docs/operations.md`) | Dex static login |
| Grafana Cloud, reached through the OTLP gateway; dashboards and alerts uploaded from `infra/grafana/` | the `grafana` container |
| The platform's own images (contract-tools, backup) built by GitHub Actions, tagged with the commit; platform services' images published by their repositories (`vX.Y.Z`), their versions in `versions.env`; all pulled from Docker Hub | contract-tools and the fixture built locally; the pinned platform service images built in their repositories (`make image`) until they are on Docker Hub |

The proxy listens on every address of the server; dashboards and the broker's management UI
are not published. In production it is also on a network of its own with IPv6, `edge`: only there does
it see the address of a visitor over IPv6, which every rate limit counts by its /64 network
(`bin/check-composition` checks both). Deploying and running the server: `docs/operations.md`. Database backups
are not built yet.

## 14. Repository layout

```
compose.yaml      the platform's own containers; includes services/*.yaml
compose.production.yaml  what differs in production
versions.env      every service's version
services/         one file per service: containers, settings, labels, volumes
Makefile, bin/, .env.example
.github/workflows/ the Deploy action (with the platform's own images), the checks on pull requests
infra/            proxy, database init, message broker, telemetry collector, Grafana
platform/
  identity/       Dex configuration
  login-check/    the door for the file and thumbnail routes
  gateways/       admin and public gateway configs, the no-services placeholder
                  schema, registered public operations, mcp-tools.ts (the public MCP
                  server's tool loading)
  admin-mcp/      tools: the Admin MCP tools enabled (their manifest is generated)
contract/         images, GraphQL conventions, events, files (identity tokens, access, the API),
                  MCP tools, labels, contract tools (compose, verify, diagram)
tests/e2e/        the browser end-to-end check of the platform
tests/fixture-subgraph/  a tiny subgraph and its tool files, used only by that check
var/supergraph/   the composed supergraphs (git-ignored, written by bin/compose-schema)
var/mcp-tools/    the services' MCP tool files (git-ignored, same)
var/admin-mcp/    Admin MCP's operation manifest (git-ignored, same)
var/access/       who may use which folders of files (git-ignored, same)
var/services/     the services' secrets, one file each (git-ignored, bin/services)
var/diagram/      the platform drawn from its labels (git-ignored, bin/diagram)
docs/             this document; operations.md: running the production server
```

The admin app, the platform services and the apps are in their own repositories (section 1).
Services and frontends never import each other's code.
