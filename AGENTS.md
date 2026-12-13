# AGENTS.md

Read [docs/architecture.md](docs/architecture.md) first; it is the source of truth for
design decisions. If a change deviates from it, update it in the same change.

## Commands

- `make up` — create `.env` and local certificates if missing, build and start everything;
  `make down` — stop (data volumes are kept).
- `make lint` — `tsc --noEmit` for every Node project (services are checked in their own
  repositories).
- `make compose-schema` — compose the gateways' supergraphs from the running services into
  `var/supergraph/` (after starting or changing a service; the gateways pick it up within 10 s).
- `make contract-verify` — contract checks for every running service.
- `bin/add-service <name> <env file>` — a service's database and broker user (passwords into
  its env file); run where the platform runs.
- `make e2e` — the browser end-to-end check of the platform, with a tiny fixture subgraph;
  the admin app's greetings screens are checked too when hello runs locally (from
  `../personal-hub-hello`: `make up` there).

Production (needs the git-ignored `.env.production` and the deploy key; see
`docs/operations.md`): `make deploy` deploys the latest `main` commit once GitHub Actions has
pushed its images; `make grafana-push` uploads `infra/grafana/` to Grafana Cloud;
`make server-env` creates the server's `.env` once.

The local login is in `.env` (`ADMIN_EMAIL`, `ADMIN_PASSWORD`). Addresses: `admin.localhost`,
`auth.localhost`, `api.localhost`, `share.localhost`, `grafana.localhost`, `traefik.localhost` (Claude's MCP
server: `admin.localhost/mcp`).

## Layout

- One folder per container image: `frontends/<name>`, `contract/tools`, `tests/e2e`,
  `tests/fixture-subgraph`. Configuration-only containers live in `infra/<name>` and
  `platform/<name>`.
- Services are not here: each lives in its own repository (`tkotosz/personal-hub-hello` is the
  template) and joins through labels and `bin/add-service` (docs/architecture.md, section 8).
  Their screens are in the admin app.
- `compose.yaml` names containers after their job, not the tool. Profiles: `local` (local
  stand-ins for external services) and `tools` (one-off containers).

## Rules that are easy to break

- Services have no login code and no proxy route (one exception: files' route on the admin
  address, behind login-check). Only gateway-admin, gateway-mcp and login-check check the login
  token. The owner's token (`OWNER_TOKEN`) never reaches a browser.
- Callers of the platform's services (files, shares) are told apart by tokens made from
  `SERVICE_TOKEN_SECRET` (`contract/files.md`, `bin/service-token`).
- Services and frontends never import each other's code.
- Services carry no UI hints. A frontend need is solved in the frontend.
- Public data is a separate read model and a separate schema; never filter the admin types.
- Every change a service makes that others may care about is announced as an event on the
  `events` exchange (`contract/events.md`). Consumers are idempotent.
- Soft-deletable data gets a restore mutation, a `Purger` and the `*.restored` / `*.purged`
  events.
- Adding a service: follow "Adding a service" in the architecture document.
- A service's admin screens and its tools for Claude (`platform/gateways/mcp/tools/<service>.graphql`)
  come in the same change; a tool is one named operation, `@mcpTool(name: "<service>_<what>")`.
- A public MCP tool (anyone, no login) is a query in
  `platform/gateways/public/mcp-tools/<service>.graphql`, over the public API only; never point
  one at private data.
- Adding a public operation: write and try it against `https://api.localhost/graphql` (open
  locally), then put the `.graphql` file in `platform/gateways/public/operations/` and restart
  gateway-public; in production only registered operations run.
- An nginx `add_header` inside a `location` drops the server-level ones: frontends include
  their security headers in every location.
- Metrics follow the `<service>_…` names the dashboards in `infra/grafana/` query.
- Configuration comes from environment variables only; secrets never go into git, images or
  build args. New variables go into `.env.example` (placeholders) and `bin/setup` (generated
  secrets).
- Pin exact image and package versions.
- Production differences live only in `compose.production.yaml` and
  `platform/identity/config.production.yaml`; `compose.yaml` stays the local setup.
- Real personal data never goes into git; test data is made up.
