# AGENTS.md

Read [docs/architecture.md](docs/architecture.md) first; it is the source of truth for
design decisions. If a change deviates from it, update it in the same change.

## Commands

- **Once, on a local platform made before the database moved to PostGIS + pgvector** (the volume
  `database` exists, `database-postgis` does not): `bin/database-switch` before the next `make up`,
  or the platform starts with an empty database (docs/operations.md, "The database switch").
- `make up` — create `.env` and local certificates if missing, give the platform services
  their settings (`bin/services`), start everything (platform services from their
  published images, `versions.env`), compose the schemas; `make down` — stop (data volumes are kept).
  `make up service=<app>` switches an app on here too, `make down service=<app>` off again (`bin/app`;
  `COMPOSE_PROFILES` in `.env` lists them).
- `make dev service=<name> [checkout=<folder>]` — build a service's checkout (`../personal-hub-<name>`)
  and run it in place of its published version; `make dev-stop service=<name>` goes back.
- `make lint` — `tsc --noEmit` for the contract tools (services and the admin app are checked
  in their own repositories).
- `make compose-schema` — compose the gateways' supergraphs from the running services into
  `var/supergraph/` (after starting or changing a service; the gateways pick it up within 10 s),
  collect their MCP tool files and their `connections.yaml` files (`var/connections/catalog.json`).
  The schema registry (the `schemas` service) checks the composition first and keeps it as the
  APIs' next version; in production it refuses breaking changes (then nothing is written).
  `bin/compose-schema --accept-breaking` publishes them on purpose, `--without-registry` composes
  without asking it (docs/architecture.md, section 6).
- `bin/check-composition` — whether Compose accepts the composition, locally and in production, and every
  service is included and has a version, rate limits count IPv6 visitors apart, and search engines are kept from
  all of the site or none of it; starts nothing (a pull request's check, with
  `bin/check-versions < versions.env`).
- `bin/check-public-queries` — tries the public API's saved queries on the public schemas of the images
  in `versions.env`; `bin/site-queries --check` — whether the site's are those of its version (both a
  pull request's checks). `make public-gateway-check`, `make site-queries-check`,
  `make clip-routes-check`, `make restart-proxy-check` — tests of their own.
- `make contract-verify` — contract checks for every running service (GraphQL conventions,
  health, metrics, MCP tool files, temporary files, event and outside-service labels, consumed
  events against the broker's bindings).
- `make diagram` — draw the platform as it runs into `var/diagram/index.html` from the
  containers' labels (`contract/labels.md`); `bin/diagram --app <folder>` adds an app that is
  not running. `make test` — the contract tools' unit tests.
- `bin/services` — the services' databases, broker users, tokens and secrets, into
  `var/services/<name>.env` (`make up` and every deploy run it); `bin/add-service <name> <env file>`
  makes one service's.
- `make e2e` — the browser end-to-end check of the platform, with a tiny fixture subgraph,
  always including the platform services (files, shares, notifier, the admin app); the apps' checks
  (activities, wornways, site) run when the app runs locally (`make up service=<app>`),
  otherwise they skip.

Production (`docs/operations.md`): `make deploy` starts the Deploy action, which brings production to
what `main` says, and follows it; to update a service, change its line in `versions.env` by pull request
first. The rest needs the git-ignored `.env.production` and the owner's key: `make grafana-push` uploads `infra/grafana/` to Grafana Cloud;
`make server-env` creates the server's `.env` once; `bin/run-fetch <service> [<run id>]` lists a
Turnout service's failed runs on the server or copies one into `var/runs/<service>/` to replay
(`docs/operations.md`, "Failed runs").

The local login is in `.env` (`ADMIN_EMAIL`, `ADMIN_PASSWORD`). Addresses: `admin.localhost`,
`auth.localhost`, `api.localhost`, `share.localhost`, `site.localhost` (the public site), `grafana.localhost`, `traefik.localhost` (the agents' MCP
server: `admin.localhost/mcp`).

## Layout

- This repository is the composition (docs/architecture.md, section 1): anything with its own
  build lives in its own repository. Here: one folder per image built here (`contract/tools`,
  `tests/e2e`, `tests/fixture-subgraph`, `platform/backup`); configuration-only containers in
  `infra/<name>` and `platform/<name>`.
- Services, platform services and apps alike: their own
  repositories, run here from published images: the version in `versions.env`, the containers,
  settings and labels in `services/<name>.yaml`, the secrets in `var/services/<name>.env`.
- Apps differ only by their profile, `apps`
  (docs/architecture.md, sections 1 and 8). Their screens are in the admin
  app's repository, their MCP tools in their own.
- `compose.yaml` names containers after their job, not the tool. Profiles: `local` (local
  stand-ins for external services), `tools` (one-off containers), `apps` and each app's name.

## Rules that are easy to break

- Services have no login code and no proxy route. The exceptions for the owner: on the admin address,
  behind login-check, the file route and the thumbnail route of photos (`/thumbnails/<id>.webp`, only
  `GET`); and one-use uploads into `inbox/` of files on the API address, `api.<domain>/uploads/<token>`,
  where the token the owner made is the credential. Only gateway-admin, admin-mcp and login-check check the login
  token. The owner's token (`OWNER_TOKEN`) never reaches a browser.
- Callers of the platform's services (files, shares, connections) are told apart by tokens made
  from `SERVICE_TOKEN_SECRET` (`contract/files.md`, `bin/service-token`).
- A service's outside credentials (client secrets, tokens, API keys) live only in connections
  (`contract/connections.md`), never in an env file or the service's database; nothing revokes
  a token at a provider (a revoke there ends every authorization of the app for the account).
- Services and frontends never import each other's code.
- Services carry no UI hints. A frontend need is solved in the frontend.
- Public data is a separate read model and a separate schema; never filter the admin types.
- Every change a service makes that others may care about is announced as an event on the
  `events` exchange (`contract/events.md`). Consumers are idempotent.
- Soft-deletable data gets a restore mutation, a `Purger` and the `*.restored` / `*.purged`
  events.
- Adding a service: follow "Adding a service" in the architecture document.
- Tool files come from the services (`contract/mcp-tools.md`): each serves its own, for the
  automations app's steps (admin) and the public MCP server (public); nothing about a service's
  tools lives here. The agents' tools are curated in Admin MCP (`personal-hub-admin-mcp`), which
  runs only the operations of its manifest (`platform/admin-mcp/tools`, `bin/compose-schema`). A service's admin screens (in the admin app) and
  its tools come in the same change; a tool is one named operation,
  `@mcpTool(name: "<service>_<what>")`. Public tools (anyone, no login) are over the public API
  only; there is no public write yet (the first one gets its own plan).
- A version in `versions.env` changes only to a published release (`bin/check-versions`; a deploy
  checks it).
- What the Deploy action prints is public: on the server only lines starting with `== ` go there
  (`bin/deploy-gate`), with no secrets in them.
- What writes to the running platform holds the deploy lock (`bin/with-lock`).
- The site's version in `versions.env` changes together with its saved queries (`bin/site-queries
  <version>`), and only after the public fields it reads are live (docs/operations.md, "The site").
- A new route on the site's address (`SITE_HOST`) names `noindex@file` first, until the opening to search engines
  (docs/operations.md, "The site").
- The public API's errors tell nothing of the service they came from (`make public-gateway-check`).
- Adding a public operation: write and try it against `https://api.localhost/graphql` (open
  locally), then put the `.graphql` file in `platform/gateways/public/operations/` and restart
  gateway-public; in production only registered operations run (`make public-gateway-check` tries a
  gateway like production's).
- Metrics follow the `<service>_…` names the dashboards in `infra/grafana/` query.
- Configuration comes from environment variables only; secrets never go into git, images or
  build args. New variables go into `.env.example` (placeholders) and `bin/setup` (generated
  secrets).
- Pin exact image and package versions.
- Production differences live only in `compose.production.yaml` and
  `platform/identity/config.production.yaml`; `compose.yaml` stays the local setup.
- Real personal data never goes into git; test data is made up.
