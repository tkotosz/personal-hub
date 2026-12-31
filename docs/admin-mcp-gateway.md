# Admin MCP's private entry

Admin MCP (`admin-mcp`, repository personal-hub-admin-mcp) runs its tools' operations through
gateway-admin. `node tests/admin-mcp-gateway/check.mjs` checks the entry on its own: it starts the
pinned Hive Gateway and Traefik with a synthetic subgraph and identity keys. It binds random
ports on localhost and removes its containers and network when it exits. The stand-in
identity service signs fixture browser and agent JWTs.

The private entry is `POST /internal/admin-mcp/graphql` inside gateway-admin. Traefik's
admin GraphQL route matches `/graphql` exactly. The private entry invokes a separate Hive
runtime in the same process, using the same composed admin supergraph as the browser.
It constructs GraphQL requests solely from the operations in its startup manifest. Subgraphs
receive the platform's owner token, the agent's name (`x-hub-client`), the correlation ID and the caller's trace (`traceparent`),
so the requests of one tool call and the events they cause are one chain in the journal.
Tokens and GraphQL data stay out of routine gateway logs.

## Wire contract

Send `Authorization: Bearer <service credential>`, `Content-Type: application/json`,
`X-Hub-Client` with the agent that is calling (`claude`, `chatgpt`, `gemini` or `muse`)
and optionally `X-Correlation-Id` and `traceparent`. The JSON object contains `id` and optional object-valued
`variables`. An ID is `sha256:` followed by the lowercase SHA-256 hex of the exact UTF-8
GraphQL document. Each document has one named query or mutation and any accompanying
fragments. Successful dispatch returns a GraphQL response. The entry returns 401 for a
missing or invalid credential, 404 for an unknown operation, 400 for an invalid payload or a client that is no agent,
405 for an unsupported method, 413 above 64 KiB and 415 for an unsupported content type.

```json
{
  "version": 1,
  "operations": {
    "sha256:<lowercase hex>": "query Fixture { fixtureOther }"
  }
}
```

## In the platform

`compose.yaml` gives gateway-admin `ADMIN_MCP_SERVICE_SECRETS` (`ADMIN_MCP_SECRET`, and
`ADMIN_MCP_PREVIOUS_SECRET` beside it while rotating) and `ADMIN_MCP_MANIFEST_PATH`
(`var/admin-mcp/manifest.json`, mounted read-only); admin-mcp gets `ADMIN_MCP_SECRET` as its
`GATEWAY_SECRET` and the same manifest. `bin/setup` and `bin/server-env` make the secret.

`bin/compose-schema` writes the manifest after each composition: the pinned Admin MCP image's
`bin/manifest --usable` with the tools named in `platform/admin-mcp/tools`, leaving out those the
composed admin API cannot answer. gateway-admin reads the manifest again when the file changes
(no restart), and treats a missing one as no operations, so it starts before the first
composition; admin-mcp reads it on each request.

Rotating the credential: move the current value to `ADMIN_MCP_PREVIOUS_SECRET`, set a new
`ADMIN_MCP_SECRET`, recreate gateway-admin and admin-mcp, then empty
`ADMIN_MCP_PREVIOUS_SECRET` and recreate them again. A new Admin MCP image whose operations
changed gets its manifest from the next `bin/compose-schema` (every deploy runs it); a changed
document gets a new ID, so between the image starting and the manifest being written, its
changed tools answer "unavailable".

`bin/compose-schema` and `bin/check-deploy` send the live manifest's operations to the schema
registry with the candidate (`ADMIN_MCP_REGISTRY_MANIFEST`), which validates them against the
candidate admin API: a composition or a service deploy that would break one is refused in
production.

## The isolated check

The isolated test Compose file accepts the host folder `MCP_FIXTURE_MANIFEST_DIR` (the check
writes the manifest into it after the gateway starts) and the credential list
`MCP_FIXTURE_SERVICE_SECRETS`. Use a separate Compose project when starting it for a client
test, then read the gateway's localhost port with `docker compose port gateway 4000` using the
same Compose file and project. Its synthetic schema supports `fixtureRead(value: String!)`,
`fixtureWrite(value: String!)`, and `fixtureOther`.
