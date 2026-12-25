# Connections

The `connections` platform service keeps the credentials services need for outside services
(Strava, Ride with GPS, Google Drive, an API key): the owner connects an outside account once,
in the admin app, and grants it to the services that may use it; a service asks connections for
a current token when it calls the outside service. No service keeps an outside credential
itself, and none is in an env file: a service's env file holds only what the platform made for
it (`bin/add-service`).

Words: a **provider** is an outside service as connections knows it (`strava`); a **client** is
the app registered at the provider (its client id and secret); a **connection** is one named
credential of the owner's at a provider ("Strava read-only"), self-contained: its own client
(oauth2; two connections may use the same app or different ones), its own scopes, its tokens or
values; a **grant**
gives a connection to a service. In GraphQL a connection is a `Credential` (a type name ending in
`Connection` is a paged list, `graphql-conventions.md`).

## A service says what it needs

A service that needs a provider serves a file and announces it with a label:

- The label `personal-hub.connections=true` on its main container.
- `GET /connections.yaml` on the platform network, on the same port as its GraphQL (`/health`'s
  origin), no token needed.

```yaml
uses:                    # what the service needs: the provider, the least scopes
  strava:
    scopes: [activity:read_all, activity:write]
  garmin: {}
providers:               # how to reach a provider (needed only once in the platform, see below)
  strava:
    name: Strava
    kind: oauth2
    grant: authorization_code          # or client_credentials
    authorize_url: https://www.strava.com/oauth/authorize
    token_url: https://www.strava.com/oauth/token
    scope_separator: ","               # default " "
    client_auth: body                  # or basic (default body)
    pkce: false                        # default false; true is S256, plain only for a provider
                                       # that supports nothing better (MyAnimeList)
    authorize_params: { approval_prompt: force }
    account: athlete.firstname         # where the token answer names the account (optional)
  garmin:
    name: Garmin Personal API key
    kind: fields
    fields:
      - { name: key, label: Personal API key, secret: true }
    expires: true                      # the owner enters an expiry date
    apply: null                        # or bearer:<field>, basic:<user>,<password>,
                                       # header:<Name>:<field>, query:<name>:<field>
```

- Provider keys are the outside-service ids of `labels.md` (`a-z0-9-`). A service that uses a
  provider needs no `providers` entry for it when another service defines it; two services that
  define the same provider must define it identically (contract-verify fails otherwise, and the
  provider is left out until they agree).
- `uses.<provider>.scopes`: the scopes the service cannot work without (oauth2 only).
- `authorize_url` and `token_url` are `https://` (connections refuses `http://` unless its
  `CONNECTIONS_ALLOW_HTTP` is set, for local stand-ins). `authorize_params` must not set
  `include_granted_scopes`, `redirect_uri`, `client_id`, `state`, `scope`, `response_type`
  or `code_challenge*`.
- Every connect asks for a fresh consent and never merges earlier grants: set the provider's
  own parameter for that (Strava `approval_prompt: force`; Google `prompt: consent` and
  `access_type: offline`). One app can hold several authorizations of one account with
  different scopes (Strava and Google, tested): that is what separate connections rely on.
- `bin/compose-schema` collects the files into `var/connections/catalog.json`
  (`{ "providers": {…}, "needs": {…}, "problems": [ … ] }`), which connections reads.

## The owner confirms a provider

A provider definition says where connections sends a client secret and a refresh token, so a
definition is not trusted because a service serves it. connections keeps the definition the
owner saw: it is stored when the owner makes the provider's first connection, and used from then
on. When the collected definition
later differs, the provider's status is `DEFINITION_CHANGED` (both definitions are in the API)
and the stored one stays in use until the owner confirms the new one. A provider no service
defines any more keeps working from its stored definition.

## Connecting (admin API, the owner only)

The admin subgraph answers only the owner (`OWNER_TOKEN`, which the gateways send,
`files.md`), apart from `{ _service { sdl } }`.

- `connectionsStatus`: every provider (definition, status, needs of each service and the
  connection granted for each), every connection (its client's id, status, scopes asked and
  granted, account, fields with secret values left out, expiry, last use, last error, grants)
  and the catalog's problems. No secret is ever in the API: not a client secret, not a token,
  not a field marked `secret`.
- `confirmProviderDefinition`.
- `createCredential` (provider, name; for oauth2 its client and the scopes),
  `setCredentialClient` (a rotated secret, another app), `connectCredential` (oauth2
  `authorization_code`: returns the address to send the browser to, with a one-use `state`
  valid for 10 minutes and, with `pkce`, the challenge; `client_credentials`: gets the first
  token right away), `completeCredentialConnect` (the admin app's `/connections/callback` page
  sends the `state`, the `code` and the `scope` it got back), `setCredentialFields`,
  `grantCredential`, `revokeCredentialGrant`, `disconnectCredential`, `deleteCredential`.
- The redirect address is connections' own setting (`https://admin.<domain>/connections/callback`),
  never taken from a request. It must be allowed at each provider's app.
- A grant: a service has at most one connection per provider (granting another replaces it); a
  connection may be granted to several services; a grant is refused when the service's file does
  not list the provider, or when the connection lacks a scope the service needs.
- **Disconnecting never revokes at the provider:** Strava's deauthorize and Google's revoke end
  every authorization of the app (Google: of every client in the same Google Cloud project) for
  the account, other connections and production included. Disconnect forgets the tokens; the
  owner revokes at the provider, knowing what that ends.
- No MCP tool takes or returns a credential value: the tools only read the status.

## A service asks for a credential

`GET /connections/<provider>/credential` on `http://connections:8080`, with
`Authorization: Bearer <SERVICE_TOKEN>` (`files.md`, "Callers and their identity"):

```json
{ "kind": "oauth2", "accessToken": "…", "expiresAt": "2026-12-14T20:31:02.000Z",
  "scopes": ["read", "activity:read_all"], "account": "…" }

{ "kind": "fields", "fields": { "key": "…" }, "expiresAt": "2027-12-10T00:00:00.000Z",
  "headers": { "Authorization": "Bearer …" } }
```

- The answer is for the connection granted to the calling service for that provider.
- An access token that expires within 5 minutes is refreshed first, one refresh at a time per
  connection (callers at the same moment get the same new token): Strava gives a new refresh
  token on a refresh, and two refreshes would lose one.
- `headers` or `query` only when the provider's `apply` says how the fields are sent. A key in
  `query` ends up in the URLs the service calls: never log them.
- 401: no token or not a service's; 403 `{"error": "not_needed"}`: the service's file does not
  list the provider; 409 `{"error": "not_granted" | "not_connected" | "client_missing" |
  "failing"}`; 503 `{"error": "provider_unavailable"}`: the provider did not answer a refresh
  (try again later; the connection is not marked failing).
- A service keeps a credential in memory only, for at most 5 minutes and never past `expiresAt`:
  never in its database, a file or a log. So a revoked grant takes effect within 5 minutes.
- A provider refusing a refresh (`invalid_grant`, a revoked app) marks the connection failing:
  the owner reconnects it.

## Events

On the `events` exchange (`events.md`), `source` = `connections`, `subject` = the connection id:

- `connections.connection.connected`, `.failed`, `.disconnected`, `.deleted`, with
  `data: { "id", "provider", "account", "services": [the services it is granted to] }`.
- `connections.grant.given`, `connections.grant.revoked`, with
  `data: { "id", "provider", "service" }`.
- `connections.notification.requested` (`notifications.md`): 14 days and 2 days before a
  connection's known expiry, and once when a connection turns failing.

No secret is ever in an event.

## Inside connections

Values are sealed (libsodium secretbox) with `CONNECTIONS_ENCRYPTION_KEY`, which
`bin/services` makes once into `var/services/connections.env`; the nightly
backup keeps the database and that file. connections never logs a request to or an answer from
a provider.
