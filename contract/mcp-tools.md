# MCP tools

A service offers MCP tools (for Claude through gateway-mcp, and for anyone's assistant through
gateway-public's public MCP server) by serving its own tool files. The platform collects them;
adding or changing a service's tools never changes personal-hub.

## Serving them

- `GET /mcp-tools/admin.graphql`: tools over the admin API, for gateway-mcp (the owner's,
  after the MCP login).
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
- At start a gateway reads its variant's folder and keeps only the tools its composed API can
  answer; each one left out is logged with the reason (a tool the API cannot answer would stop
  the whole MCP server). `bin/compose-schema` restarts the gateway when its API or its tool
  files changed.
- Results come back as JSON text (no output schemas: the MCP plugin describes custom scalars
  wrongly there).
- `make contract-verify` checks each announced file: it parses, holds only named operations,
  each with `@mcpTool`, a name starting with `<service>_`, and a description.
