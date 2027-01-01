# Labels

A container tells the platform about itself with Docker labels. Services put them on their
**main container** (the one with `personal-hub.subgraph`); the platform's own containers carry
theirs in `compose.yaml`. `bin/compose-schema` reads them to compose the gateways, the collector
reads `personal-hub.metrics`, `bin/diagram` draws the platform from all of them, and
`make contract-verify` checks them.

Lists are comma-separated; spaces around an item are ignored.

## Every label

| Label | On | Value | Used by |
|---|---|---|---|
| `personal-hub.subgraph` | a service's main container | the service's name (`a-z0-9-`) | compose-schema, everything below |
| `personal-hub.subgraph.admin` | a service | `http://<container>:<port>/graphql/admin` | compose-schema (architecture, section 6) |
| `personal-hub.subgraph.public` | a service with public data | `http://<container>:<port>/graphql/public` | compose-schema |
| `personal-hub.mcp-tools` | a service with tools | `admin`, `public` or both | compose-schema (`mcp-tools.md`) |
| `personal-hub.connections` | a service with a `connections.yaml` | `true` | compose-schema (the catalog), contract-verify (`connections.md`) |
| `personal-hub.metrics` | any container | the port of `/metrics` | the collector |
| `personal-hub.files.read`, `personal-hub.files.write` | a service using others' folders | folders (`files.md`) | compose-schema (the access map) |
| `personal-hub.writable-volumes` | a service with another writable volume | volumes besides `<service>-cache` (`<service>-traces` for a Turnout service's kept failed runs) | contract-verify (temporary files) |
| `personal-hub.events.publishes` | a service that publishes | event types or patterns | bin/diagram, contract-verify |
| `personal-hub.events.consumes` | a service that consumes | binding patterns | bin/diagram, contract-verify |
| `personal-hub.external` | any container talking to an outside service | outside service ids | bin/diagram, contract-verify |
| `personal-hub.zone` | the platform's own containers | `edge`, `gateway`, `client` or `infrastructure` | bin/diagram |
| `personal-hub.description` | any container | one short line | bin/diagram |

A public route (Traefik's own labels) names the proxy's middleware `compress@file` when its answers are
text (`infra/proxy/middlewares.yaml`); pictures pass through it as they are. A rate limit has
`….ratelimit.sourcecriterion.ipstrategy.ipv6subnet: "64"` beside its numbers, and a limit of the requests at once
(`….inflightreq.amount`) the same: one visitor over IPv6 has that many addresses (`bin/check-composition`).

## Events

- `personal-hub.events.publishes=activities.activity.*` lists the event types the service puts on the
  `events` exchange (`events.md`), exact (`activities.activity.imported`) or as a pattern with `*`
  for one word and `#` for any number of words, as RabbitMQ binds them. Every item starts with
  the service's own name and a dot: a service publishes only its own types.
- `personal-hub.events.consumes=activities.activity.imported` lists the binding patterns of
  the service's queues (`<service>` or `<service>.*`) on the `events` exchange.
  `make contract-verify` compares them with the broker's real bindings: a binding the label lacks,
  or a pattern with no binding, fails. A consumer has its queue once its worker has run.
- A service that neither publishes nor consumes has neither label.

How `bin/diagram` reads them: a published type and a binding pattern that can match the same
event link two services. A consumed pattern that starts with a wildcard
(`*.searchDocument.updated`) makes its service a **collector**: the services publishing into it
take part in its convention, shown as a badge with the collector's name, and its own events back
to them (`search.reindex.requested`) belong to the convention too. A pattern of wildcards only
(`#`, `*.*.*`) listens to every event. Every other link is a direct one; the page lists those on its
own. Picking a service in the drawing shows all of its links.

## Outside services

`personal-hub.external=garmin,strava` names the services outside the platform a container talks
to, by id (`a-z0-9-`). A service that reaches one only through another service (files for
Google Drive) does not name it. Ids in use:

| Id | Name |
|---|---|
| `google-drive` | Google Drive |
| `google-login` | Google sign-in |
| `garmin` | Garmin Connect |
| `strava` | Strava |
| `ride-with-gps` | Ride with GPS |
| `openstreetmap` | OpenStreetMap (the peaks, towns and regions of whole countries, through a public Overpass API server) |
| `cloudflare-r2` | Cloudflare R2 |
| `grafana-cloud` | Grafana Cloud |
| `web-push` | Browser push services |
| `lets-encrypt` | Let's Encrypt |
| `cloudflare-dns` | Cloudflare DNS |
| `gmail` | Gmail (and its push through Google Pub/Sub) |
| `web-feeds` | Web feeds: the RSS and Atom feeds of sites the owner follows |
| `imdb` | IMDb (the owner's ratings and watchlist, through its website's API) |
| `myanimelist` | MyAnimeList (the owner's public anime and manga lists, through its API) |
| `myanimelist-account` | MyAnimeList (the owner's own account, to change the lists) |
| `mangaupdates` | MangaUpdates (new chapters of the manga the owner reads, through its public API) |
| `teletal` | Teletál (its weekly menus and dish pages, public) |
| `open-meteo` | Open-Meteo (weather forecasts, public) |
| `anthropic` | Anthropic (its Claude API reads the mails about orders) |
| `steam` | Steam (the owner's games, through its Web API) |
| `ncore` | nCore (latest uploads through RSS) |

A new id is added to this table (and to `bin/diagram`'s names) in the same change; the diagram
shows an unknown id as written.

## Zones

`personal-hub.zone` places the platform's own containers in the drawing: `edge` (the proxy,
identity, login-check), `gateway` (the three gateways), `client` (the admin app, the site),
`infrastructure` (database, message broker, collector, grafana, backup). Services need no zone:
a service in the platform's own Compose project is a platform service, any other an app.
