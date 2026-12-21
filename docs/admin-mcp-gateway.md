# Admin MCP gateway prototype

Run `node tests/admin-mcp-gateway/check.mjs` from the Hub checkout. The check starts the
pinned Hive Gateway and Traefik with a synthetic subgraph and identity keys. It binds random
ports on localhost and removes its containers and network when it exits. The stand-in
identity service signs fixture browser and agent JWTs.

The private entry is `POST /internal/admin-mcp/graphql` inside gateway-admin. Traefik's
admin GraphQL route matches `/graphql` exactly. The private entry invokes a separate Hive
runtime in the same process, using the same composed admin supergraph as the browser.
It constructs GraphQL requests solely from the operations in its startup manifest. Subgraphs
receive the platform's owner token and the correlation ID. Tokens and GraphQL data stay out
of routine gateway logs.

## Wire contract

Send `Authorization: Bearer <service credential>`, `Content-Type: application/json`
and optionally `X-Correlation-Id`. The JSON object contains `id` and optional object-valued
`variables`. An ID is `sha256:` followed by the lowercase SHA-256 hex of the exact UTF-8
GraphQL document. Each document has one named query or mutation and any accompanying
fragments. Successful dispatch returns a GraphQL response. The entry returns 401 for a
missing or invalid credential, 404 for an unknown operation, 400 for an invalid payload,
405 for an unsupported method, 413 above 64 KiB and 415 for an unsupported content type.

```json
{
  "version": 1,
  "operations": {
    "sha256:<lowercase hex>": "query Fixture { fixtureOther }"
  }
}
```

## Local configuration and rotation

In an isolated gateway instance, mount the build-generated manifest read-only and set
`ADMIN_MCP_MANIFEST_PATH` to its path inside the container. Set `ADMIN_MCP_SERVICE_SECRETS`
to a dedicated secret generated with `openssl rand -hex 32`. Issue the same value to Admin MCP
through its local configuration. The isolated test Compose file accepts the host path
`MCP_FIXTURE_MANIFEST` and the credential list `MCP_FIXTURE_SERVICE_SECRETS`. Use a separate
Compose project when starting it for a client test, then read the gateway's localhost port
with `docker compose port gateway 4000` using the same Compose file and project. Its
synthetic schema supports `fixtureRead(value: String!)`, `fixtureWrite(value: String!)`,
and `fixtureOther`.

To rotate credentials, restart the gateway with the old and new values in a comma-separated
list, switch Admin MCP to the new credential, then restart the gateway with the new value
alone. To roll forward and retain rollback compatibility, register the union of the old
and new build manifests before switching the client. A changed document gets a new ID.
Retain an old document until its client rollback window closes, then remove it from the
gateway manifest and restart.

The composition and pre-deploy registry checks read `var/admin-mcp/manifest.json` when
present. Supply the same artifact the gateway uses, including any rollback operations.
Set `ADMIN_MCP_REGISTRY_MANIFEST=/work/admin-mcp/manifest.json` in the environment of the
check scripts to require it. A missing required manifest or mismatched ID stops the check.
The registry validates all included documents against the candidate admin API.
