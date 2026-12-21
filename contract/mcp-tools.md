# MCP tools

A service offers tool operations by serving its own tool files: its admin ones are the steps of
the owner's automations rules (below), its public ones the tools of gateway-public's public MCP
server, for anyone's assistant. The platform collects them; adding or changing a service's tools
never changes personal-hub. (Claude reaches private data through Admin MCP, repository
personal-hub-admin-mcp, whose tools are curated there, not collected from these files.)

## Serving them

- `GET /mcp-tools/admin.graphql`: tools over the admin API, the automations app's steps.
- `GET /mcp-tools/public.graphql`, only with public data: tools over the public API, for
  gateway-public's MCP server (no login).
- On the platform network, on the same port as the service's GraphQL (`/health`'s origin), no
  token needed; `content-type: application/graphql`.
- The label `personal-hub.mcp-tools=admin,public` (the variants served) on the main container
  announces them.

## A tool file

- Only named operations, one per tool, each marked
  `@mcpTool(name: "<service>_<what>", description: "…")`; no fragments.
- The tool's inputs are the operation's variables; its description is what an assistant reads
  to choose it: say what it does, what the inputs mean, and what to do with the answer.
- `{ADMIN_URL}` in a tool file becomes the admin app's address (`https://admin.<domain>`), so a
  tool can give the owner a link to a page there (a file to open, the upload screen): bytes
  never go through a tool. One way in from a chat: files' `files_upload_url` makes a one-use URL
  that Claude's code sandbox sends an attached file to (`contract/files.md`, "Uploads").
- How an assistant may treat a tool comes from the operation: a query only reads; a mutation
  writes; it is **destructive** (an assistant asks before using it, by default) when its field
  is `delete…`, `revoke…` or `purge…`, or when the tool marks it
  `@mcpTool(…, confirm: "always")` (for example making a private file public: nothing is
  deleted, but it cannot be taken back from whoever downloaded it).
- **Public tools:** whatever the public API offers can be a tool. The public API has no
  mutation yet; the first public write gets its own plan (abuse protection: registration, rate
  limits, a captcha or a token from a page; where the input goes: a submissions area, never
  straight into private data) and would then be offered as a writing tool.

## What the platform does with them

- `bin/compose-schema` fetches every announced file with the subgraphs and writes
  `var/mcp-tools/<variant>/<service>.graphql` (a variant's folder is replaced whole). A file
  that cannot be fetched gives that service no tools this time; `make contract-verify` fails it.
- At start gateway-public reads the public folder and keeps only the tools its composed API can
  answer; each one left out is logged with the reason (a tool the API cannot answer would stop
  the whole MCP server). `bin/compose-schema` restarts it when its API or its tool files
  changed.
- Results come back as JSON text (no output schemas: the MCP plugin describes custom scalars
  wrongly there).
- `make contract-verify` checks each announced file: it parses, holds only named operations,
  each with `@mcpTool`, a name starting with `<service>_`, and a description.

## The catalog for automations

The automations app turns the same tool operations into the steps of the owner's rules ("when
this happens, do that"), so a service's tools are steps there without changes in automations.
`bin/compose-schema` writes what it needs into `var/catalog/`, which the app mounts read-only
(`/opt/personal-hub/var/catalog` on the server):

- `services.json`: the running services as `var/subgraphs.json` lists them (name, admin subgraph
  address, `personal-hub.events.publishes`), so a rule can start on or wait for any published
  event type;
- `tools/<service>.graphql`: each service's admin tool file, as collected.

The folder is never replaced (a bind mount would keep the old one): each file is written beside
its place and moved there, and the files of services that stopped are removed. A step calls an
operation on the owning service's admin subgraph, with the tool's text minus its `@mcpTool`
directive, as the owner (`docs/architecture.md`, section 5); an operation that reads fields
another service adds through federation therefore fails as a step. A tool's markings carry over:
a destructive one runs only in a step that allows it explicitly.
