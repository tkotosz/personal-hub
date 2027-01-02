# Operations

How the production server is run. Design decisions are in [architecture.md](architecture.md).

## The server

- One server; the platform lives in `/opt/personal-hub`, a clone of this repository with the
  deployed commit checked out.
- SSH only as `deploy`, with a key; root login and passwords are off. The `deploy` user is in
  the `docker` group and may use `sudo`.
- Every service runs from there too, the apps included: one Compose project.
- `/opt/personal-hub/.env` holds the production settings and secrets. It names both Compose
  files (`COMPOSE_FILE=compose.yaml:compose.production.yaml`), so plain `docker compose …`
  in that folder works. It is created once by `bin/server-env` and edited only on the server.
- The server's own firewall (`ufw`) lets in 22, 80 (redirects to HTTPS) and 443. Docker
  bypasses `ufw` for the ports it publishes, so production publishes only the proxy's 80 and
  443.
- The proxy gets one wildcard certificate from Let's Encrypt through the Cloudflare DNS
  challenge and renews it itself.
- Unattended upgrades install Ubuntu's security updates. Docker's packages are held at their
  installed versions (`apt-mark showhold`); upgrade them deliberately.

On the development machine, `.env.production` (git-ignored) holds what the scripts need: the
server's address, the domain, and the tokens. The deploy key is `~/.ssh/personal-hub-deploy`.

```sh
ssh -i ~/.ssh/personal-hub-deploy deploy@<server address>
cd /opt/personal-hub
```

## Deploying

Production runs what this repository's `main` says. **To update a service:**

1. Release it in its own repository (`vX.Y.Z`; its workflow publishes the image). For the services that
   still have `VERSION` in their Makefile, that is changed first.
2. Change its line in `versions.env` here, by pull request; GitHub's own editor will do. The pull
   request's checks say whether the image exists and the composition is valid. Merge it.
3. Start the **Deploy** action: on GitHub, Actions → Deploy → Run workflow, or `make deploy`, which
   starts it and follows it.

Several services, a new setting, or a change to the platform itself go the same way. A deploy takes
everything on `main`, so what is merged is ready for production. **A new field goes live before the admin app
that reads it,** in a deploy of its own: a deploy composes the APIs last, and until then the gateway refuses the
new app's queries. The run:

1. builds the platform's own images (contract-tools, backup, database) for the commit;
2. **checks, changing nothing** (`bin/check-deploy`): pulls the images that change and has the schema
   registry compare their APIs with the live ones. Refused, the run ends here and production is as it
   was; correct `main` with another pull request, or, when the change is meant, start the action with
   "Accept breaking API changes" (`ACCEPT_BREAKING=1 make deploy`);
3. **deploys** (`bin/server-update`): sets `IMAGE_TAG`, pulls, starts the database and the broker, gives
   the services their settings (`bin/services`: made once in `var/services/<name>.env`, kept after),
   restarts the proxy when its files changed (`bin/restart-proxy`), runs
   `docker compose up -d --wait`, and restarts the containers whose configuration files (Dex, gateways,
   collector, broker) changed since the last deploy that succeeded (`var/deployed`), because Compose does
   not notice a changed file that a container mounts;
4. reports in its summary what should run, what runs, its health, and which services have a newer release.

**When it fails in step 3,** the run is red and names the containers that are not well. Nothing is rolled
back, because a migration may have run. The whole output is on the server, in `/opt/personal-hub/var/deploys/`;
the action's log is public, so it shows the steps only.

**To go back,** put the older version into `versions.env` by pull request (or revert the pull request) and
deploy. Database migrations do not run backwards by themselves.

One deploy runs at a time: GitHub keeps the runs in order, and on the server `bin/deploy-gate`,
`bin/server-update` and `bin/compose-schema` hold a lock (`bin/with-lock`, `var/deploy.lock`), for which a
second one waits up to 30 minutes.

Every deploy ends with `bin/compose-schema`: the gateways' supergraphs are composed from the
services running on the server and picked up within 10 seconds, and the services' MCP tool
files are collected (gateway-public is restarted when its API or tools changed, as it checks
its tools at start), and Admin MCP's manifest is written anew (gateway-admin and admin-mcp read
it again). If composition fails, or the schema registry
refuses it ("The schema registry" below), the deploy fails and the gateways keep the previous
schema. However it ends, the hub is told (`platform.deploy.finished`), so the journal shows every
deploy. Dashboard or alert changes in
`infra/grafana/` need `make grafana-push`.

### Deploying without GitHub Actions

When GitHub Actions is down, with the owner's own key: build and push the three images of the commit
(`docker build --platform linux/amd64 -t tkotosz/personal-hub-contract-tools:<commit> contract/tools`, the
same for `backup` from `platform/backup`; `database:18` only when `infra/database` changed), then on the
server, in `/opt/personal-hub`: `bin/deploy-gate check <commit>` and `bin/deploy-gate deploy <commit>`.

### The deploy key

The action has a key of its own. In the server's `~/.ssh/authorized_keys` it is tied to one script:

```
restrict,command="/opt/personal-hub/bin/deploy-gate" ssh-ed25519 AAAA… personal-hub deploy action
```

So it can ask for the status, a check or a deploy of a commit on `main` that is not older than the one
running, and nothing else: no shell, no files, no forwarding. The private key, the server's address and its
host key are secrets of the GitHub environment `production` (`DEPLOY_SSH_KEY`, `DEPLOY_HOST`,
`DEPLOY_KNOWN_HOSTS`), which only `main` may use. The owner's key, which can do everything, is never given
to GitHub.

- **A new key:** `ssh-keygen -t ed25519 -N '' -C 'personal-hub deploy action' -f <file>`, its public half in
  place of the old line on the server, its private half into the secret
  (`gh secret set DEPLOY_SSH_KEY --env production < <file>`), then delete the files.
- **A new server:** the line on it, `DEPLOY_HOST`, and `ssh-keyscan -t ed25519 <address>` compared with the
  server's own `/etc/ssh/ssh_host_ed25519_key.pub` before it goes into `DEPLOY_KNOWN_HOSTS`.
- **An approval before each deploy:** the environment's setting "Required reviewers" on GitHub.

## Alerts

The rules are in `infra/grafana/provisioning/alerting.yaml`; its first lines say which labels a rule
must carry. They are emailed to `ADMIN_EMAIL`, and the journal reads them for the admin app.

- **A new rule** goes there, then `make grafana-push`. A rule on a new metric goes up after the
  service that gives it is deployed.
- **The journal's access** is a connection of the kind "Grafana (read only)", granted to journal: the
  address of the hosted Grafana and the token of a service account with the role Viewer (Grafana:
  Administration → Users and access → Service accounts). Without it, or with a token Grafana refuses,
  every service is "not known" after 10 minutes.
- **"Service gone"** compares what runs with what should: the services in `var/catalog/services.json`
  (the last `bin/compose-schema`) and the parts of the platform measured in the last 7 days. Retiring a
  service ends with `bin/compose-schema`, or it alerts.
- **Try rules without production:** start `grafana/otel-lgtm` with the file mounted as `compose.yaml`
  does, send it made-up measurements over OTLP, and read `/api/prometheus/grafana/api/v1/rules`.

## Looking at it

- The admin app's Journal page: on top, which services have a problem now and since when, and what
  went wrong in the last days.
- Grafana Cloud: logs of every container, metrics, traces, the Platform dashboards, alerts. It is the
  free tier; how much of it is used is in its data source `grafanacloud-usage`:
  `grafanacloud_org_traces_usage` and `grafanacloud_org_logs_usage` (GB this month, of 50 each) and
  `grafanacloud_org_metrics_billable_series` (of 10,000).
- On the server: `docker compose ps`, `docker compose logs -f <container>`, `free -m`,
  `docker stats --no-stream`.
- The message broker's management UI is not published in production. Use its command line
  instead: `docker compose exec message-broker rabbitmqctl list_queues`.
- The broker keeps its users, permissions and exchanges in the `message-broker` volume, in
  a folder named after its node, `rabbit@message-broker` (the fixed `hostname` in
  `compose.yaml`; a changed hostname starts an empty node). If they are ever lost, run
  `bin/add-service <name> var/services/<name>.env` for each service, then `bin/services` and
  `docker compose up -d` (it runs the services' migrations, which declare their exchanges, and picks up
  the new passwords).

## Failed runs

The services built with Turnout (the platform services connections, journal, notifier and search; the
apps automations, bills, explore, food, health, inventory, mail, media, photos, preferences, trips and weather) keep every run
where a step threw: a `turnout.trace/1` file, without values, in `/app/var/traces` on the service's
volume `<service>-traces`, mounted on all of its containers (listed in the label
`personal-hub.writable-volumes`). The volume lasts across deploys and is not backed up; a service
keeps at most 200 runs a pipeline, the oldest removed first. The files are
`<pipeline>/<run id>.json`, beside `_pipelines/` with the pipelines' documents the runs are
replayed on. Run ids start with the time of the run, so they sort by time.

- **The panel:** "Something broke: Turnout runs and stages" on the Platform overview lists the
  latest spans with an error status from Tempo (TraceQL): each stage that threw, with what it
  threw, and the run holding it, with its `turnout.run_id`. A stage's run is the row of the same
  trace (Span ID opens the whole trace).
- **The alert:** "Something broke" fires for 10 minutes on each log line of a step that threw
  (`Something broke in <step>: …`, written by Turnout's `LogFailures`), one alert per service and
  run id (`extra.service`, `extra.runId`); its email names the `bin/run-fetch` line. It reads the
  logs (Loki) rather than the spans: alerting on TraceQL is experimental and Grafana Cloud turns it
  on only through Support. The span query to use once it is on, tested on the local Grafana:
  `{ status = error && (span.turnout.run_id != nil || span.turnout.kind != nil) } |
  count_over_time() by (resource.service.name)`, as an instant query with a threshold above 0.
- **A database restart:** a deploy recreates the database only when its image changed
  (`infra/database`, or the outside image under it rebuilt under the same tag): it runs from the
  fixed tag `tkotosz/personal-hub-database:18`, and an unchanged build keeps the same digest. The
  workers that run use cases on a timer (automations, notifier) ask the database before each round and skip the round with a warning, `Database unreachable, round skipped`,
  while it does not answer, so a restart keeps no failed run and pages nothing; after five such
  rounds a worker starts again with a new connection. A database down for longer pages as
  "Container not answering": each service's `/metrics` reads it.
- **Fetching a run:** `bin/run-fetch <service>` lists the service's newest kept runs (run id,
  pipeline); `bin/run-fetch <service> <run id>` copies that run and `_pipelines/` from the server
  (through `docker compose exec` there) into `var/runs/<service>/` here (git-ignored) and prints
  the lines that replay it from the service's checkout: `vendor/bin/turnout view --traces
  <that folder>` on boards in the browser, `vendor/bin/turnout run <run id> --traces <that
  folder>` as text. `DRY_RUN=1` prints the command it would run on the server.
- On the server itself: `docker compose exec <service> vendor/bin/turnout runs --failed`.

## Emergency access: when Google login fails

The admin app logs in only through Google. If that breaks (Google is down, the client secret
was revoked, the allowed address changed), switch on Dex's password login for a moment.

1. On the development machine, make a password and its hash:
   ```sh
   password=$(openssl rand -base64 18 | tr -d '/+='); echo "$password"
   docker run --rm php:8.5-cli-alpine php -r 'echo password_hash($argv[1], PASSWORD_BCRYPT), "\n";' "$password"
   ```
2. On the server, in `/opt/personal-hub/.env`:
   `IDENTITY_CONFIG=config.yaml` and `ADMIN_PASSWORD_HASH='<the hash>'` (with the single
   quotes). `config.yaml` is the local configuration: password login for `ADMIN_EMAIL`, no
   Google.
3. `docker compose up -d identity`, then log in at `https://admin.<domain>` with `ADMIN_EMAIL`
   and the password.
4. Afterwards set both back to empty and run `docker compose up -d identity` again.

Tokens issued meanwhile stay valid until they expire (an hour).

If the admin app itself is broken, the data is reachable directly:

```sh
docker compose exec database psql -U postgres -d <service>
```

## Backups

Every night at 03:30 UTC the `backup` container (production only, `platform/backup/`)
dumps every database on the database server, adds the settings files (`/opt/personal-hub/.env`,
`/opt/personal-hub/var/services/`), packs them into one archive, encrypts it with
[age](https://age-encryption.org) and uploads it to the R2 bucket `personal-hub-backups`
as `personal-hub-<date and time>.tar.age`.

- The server has only the public key (`BACKUP_AGE_RECIPIENT`), so it cannot read its own
  backups. The private key is `~/.config/personal-hub/backup.agekey` on the development
  machine; a copy is in the password manager. Without it the backups cannot be read.
- The bucket deletes backups after 30 days (lifecycle rule) and a bucket lock keeps them from
  being deleted or overwritten before that, also by the server's token (it may write objects
  but not change bucket rules).
- Each upload logs one line, `"msg":"backup uploaded"`, with the file name, size and the
  databases. The alert "Backup missing" fires when there has been none for 26 hours; alerts
  are emailed to `ADMIN_EMAIL` (`make grafana-push` sets the contact point).
- Each backup's end is an event too (`backup.run.finished`, `contract/events.md`), so the journal
  shows it, a failed one as a failure.
- A backup now, for example before a risky change: `docker compose exec backup backup.sh now`
  (inside the running container, so its log line counts for the alert).
- On the development machine, `bin/backup-fetch` lists the backups and
  `bin/backup-fetch latest` (or a file name) downloads and decrypts one into
  `var/backups/<name>/`: `globals.sql` (the roles), one `<database>.dump` per database, and
  `settings/`.

### Restoring

**One database, onto the running server** (data lost or damaged), for example activities':

```sh
bin/backup-fetch latest                       # on the development machine
scp -i ~/.ssh/personal-hub-deploy var/backups/<name>/activities.dump deploy@<server>:/tmp/
# on the server, in /opt/personal-hub: stop the service, replace the database's contents, start it
docker compose stop activities activities-worker
docker compose cp /tmp/activities.dump database:/tmp/activities.dump
docker compose exec database pg_restore -U postgres --clean --if-exists --no-owner --role=activities -d activities /tmp/activities.dump
docker compose start activities activities-worker
```

A database with extensions (the brain's: `unaccent`, `pg_trgm`, `postgis`, `vector`) gets them
first, as the superuser, with `bin/add-extensions <name> <extension>…`: restored with
`--role=<name>`, the dump cannot make them itself.

To fetch back only some rows, restore the dump into a throwaway local PostgreSQL instead and
copy them over by hand.

**The whole server** (lost or replaced), onto a server prepared like the current one (the
`deploy` user, Docker, a clone of this repository in `/opt/personal-hub`):

1. `bin/backup-fetch latest` on the development machine.
2. Copy `settings/personal-hub.env` to the server as `/opt/personal-hub/.env` (mode 600),
   `settings/services/` to `/opt/personal-hub/var/services/`. (Backups made before 2026-12-24 also
   have a folder for each app, `settings/apps/<name>/`: its `.env` becomes `var/services/<name>.env`.
   Before 2026-12-23 those are in `settings/services/<name>/`, and the platform services' files in
   `settings/platform-services/`.) Never start without
   `var/services/`: the deploy would make new secrets, and with a new encryption key every stored
   connection is lost.
3. Deploy by hand ("Deploying without GitHub Actions"; `bin/server-update $(git rev-parse HEAD)`, as
   there is no registry to check with yet): the platform starts with empty volumes, created with the passwords from the
   restored `.env`.
4. For each service: `bin/add-service <name> var/services/<name>.env` on the server
   (creates its database role and broker user again, with new passwords written into its settings),
   then once `bin/services`; its extensions with `bin/add-extensions` if it has any (`bin/services`
   names them), restore its dump as above, then `docker compose up -d`.
5. Restore the identity provider's database (`identity.dump`, role `identity`) the same way,
   then `docker compose restart identity`: logins and sessions continue.
6. Point the DNS records at the new server if its address changed.

### The database switch (once, 2026-12)

The platform's PostgreSQL moved from `postgres:18.7-alpine` (volume `database`) to its own image
with PostGIS and pgvector (`infra/database`, volume `database-postgis`), by dump and restore:
never the old data directory under the new image (Alpine and Debian sort text differently, so
old text indexes would be silently wrong). `bin/database-switch` does it, run in the platform's
folder after checking out the commit that brings the new image and before starting the rest:

```sh
# on the server, in /opt/personal-hub (in place of the usual bin/deploy):
docker compose exec backup backup.sh now     # a backup first
previous=$(git rev-parse HEAD)
git fetch -q origin && git checkout -q --detach <the new commit>
bin/database-switch                           # stops the writers, dumps, restores, compares, starts them
bin/server-update "$previous"
# locally, in the platform's checkout, after pulling: bin/database-switch, then make up
```

It stops every container on the platform network but the database and the message broker
(services of other compose projects too), counts every table's rows and dumps with `pg_dumpall`,
starts the new image on the new volume, restores, and compares the counts; the expected restore
errors are only the roles `postgres` and `identity` and the database `identity`, which the new
volume's first start already made. Anything else stops it, with nothing started again.
Rehearsed on the server against a copy (21 databases, 132 tables, every count equal).

**Rollback:** `docker compose stop database && docker compose rm -f database`, check out the
previous commit, `docker compose up -d database` (the old image on the untouched old volume),
then `bin/server-update` and start the services that `var/database-switch/stopped` lists. Once
the new database has run for a while, the old volume can go: `docker volume rm
personal-hub_database`.

## Keeping secrets out of git

Three checks stop a secret before it becomes public: the gitleaks pre-commit hook on the
development machine (`bin/setup` turns it on here; in the other repositories
`git config core.hooksPath .githooks` once per clone), and on GitHub secret scanning with push
protection, which refuses a push that contains a known kind of token. Secrets live only in
the git-ignored `.env` files and in the repository's Actions secret `DOCKERHUB_TOKEN`.

## The schema registry

The `schemas` platform service checks every composition before the gateways get it, and keeps
every published version of the APIs (docs/architecture.md, section 6). In production a breaking
change, or one that breaks a known operation (an MCP tool, a registered public operation), is
refused: `bin/compose-schema` prints what it found, writes nothing and exits 1, so the deploy that
ran it fails and the gateways stay on the live API.

- **A refused composition:** fix the service and deploy it again. A change that is meant (a field
  removed after its deprecation, a service taken away for good) is published on purpose, on the
  server: `cd /opt/personal-hub && bin/compose-schema --accept-breaking` (kept in the registry as
  accepted).
- **Before a deploy starts anything**, `bin/check-deploy` has the registry check the new versions' schemas
  together; the action's "Accept breaking changes" (`ACCEPT_BREAKING=1 make deploy`) lets a meant change
  through, here and at the composition.
- **The history:** `schemaVersions(variant: ADMIN)` and `schemaChecks` on the admin API; locally,
  every composition is in it too (accepted there, since apps come and go).
- **A registry that is broken:** the gateways do not need it (they read `var/supergraph/`); to
  compose without it until it is fixed, `bin/compose-schema --without-registry` (nothing is checked
  or recorded).

## Services

Every service is
part of the platform's deploy, from its published image (`versions.env`, `services/<name>.yaml`); the settings are in `/opt/personal-hub/var/services/`
(backed up nightly with the rest). The notifier's file holds the platform's VAPID key pair: lost,
every device has to allow notifications again. Mail's holds two settings put there by hand, which switch
on Gmail's push: `MAIL_PUBSUB_TOPIC` and `MAIL_PUSH_SENDER` (what they are: the mail repository's README;
private, a copy is in `~/.config/personal-hub/mail-push.env` on the development machine). Search's index (the `search-cache` volume) is not
backed up: emptied, it is rebuilt by search asking every service for its documents again (also by
hand: `reindexSearch` in the admin API).

**The production drawing:** `bin/diagram` draws whatever platform it runs beside, so on the
server it draws production (the server's `.env` selects `compose.production.yaml`):
`ssh <server> 'cd /opt/personal-hub && bin/diagram --stdout' > production.html` on the
development machine (it runs the deployed contract-tools image, so it needs a deploy that
includes `bin/diagram`).

## Agents

Claude, ChatGPT, Gemini and Muse reach the private data through Admin MCP (admin-mcp) at
`https://admin.<domain>/mcp`, beside the admin app's `/graphql` (architecture, section 5). Each
logs in as its own client in Dex (`claude`, `chatgpt`, `gemini`, `muse`), without a secret. An agent's other
programs come through that login (Claude Code, Codex).

**Claude**, once per Claude account: in the Claude app, Settings → Connectors → Add custom
connector. URL `https://admin.<domain>/mcp`; under Advanced settings, OAuth Client ID `claude`
and no secret. Then Connect: Google login, then Dex's "Grant access". The connector works in
the Claude apps and in Claude Code logged in with the same account. Each tool can then be set
to always allowed, needs approval, or blocked.

**ChatGPT, Gemini and Muse** need their callback in the server's `.env`; `docker compose up -d identity`
then takes a change over. Dex compares it exactly.

- ChatGPT: the app's form for a custom MCP server shows the callback
  (`https://chatgpt.com/connector/oauth/<id>`) and may make a new one each time it is opened. Leave
  the form open, set the callback as `CHATGPT_CALLBACKS`, then finish it: authentication OAuth, client
  ID `chatgpt`, no secret, token endpoint authentication `none`. Codex, logged in with the same ChatGPT
  account, then has the server too, as a plugin: don't add it there with `codex mcp add`.
- Gemini: Antigravity's callback `https://antigravity.google/oauth-callback` as `GEMINI_CALLBACKS`; in
  `~/.gemini/config/mcp_config.json` the server's `serverUrl` and `oauth.clientId` `gemini`. Log in
  with `/mcp`.
- Muse, Meta's agent: its app's callback `https://agent.meta.ai/api/hatch/oauth/callback` as `MUSE_CALLBACKS`. Ask Muse
  in the chat for a custom connector to the MCP server's URL, streamable HTTP with OAuth; its form asks for the client ID,
  `muse`, and for no secret. The login runs in the phone's browser, which has to be logged in at `muse.ai` with the same
  account as the app: otherwise it ends on Muse's own login page, and nothing is connected.

**One login per client:** Dex keeps one login (refresh token) per client and user, and a new one ends the
one before it. So only one program can log in as an agent, on one computer. A second one that has to log
in by itself, as the Gemini app may once it offers custom MCP servers, needs a client of its own here
and in Admin MCP's `Agent`, which says whose it is.

Which tools it offers: those named in `platform/admin-mcp/tools` whose operations are in
`var/admin-mcp/manifest.json` (`bin/compose-schema` prints `Left out <tool>` for one whose
service is not composed). New or changed tools come with a new Admin MCP image: change
`ADMIN_MCP_VERSION` in `versions.env`, name a new tool in `platform/admin-mcp/tools`, deploy. Its counters by tool and
outcome are on its `/metrics` (scraped like the other services').

Admin MCP's credential at gateway-admin's private entry is `ADMIN_MCP_SECRET` in the server's
`.env` (`bin/server-env` makes it; on a server set up before it, append
`ADMIN_MCP_SECRET=$(openssl rand -hex 32)` there once). Rotating it: move the current value to
`ADMIN_MCP_PREVIOUS_SECRET`, set a new `ADMIN_MCP_SECRET`, `docker compose up -d gateway-admin
admin-mcp`; then empty `ADMIN_MCP_PREVIOUS_SECRET` and run the same again.

The public MCP server (`https://api.<domain>/mcp`, gateway-public; architecture, section 6)
needs no login and offers the public tools only: anyone can add it. In a Claude app: Settings →
Connectors → Add custom connector, URL `https://api.<domain>/mcp`; Claude finds no sign-in
method, so nothing else is asked. In Claude Code: `claude mcp add --transport http
personal-hub-public https://api.<domain>/mcp`. Its tools: `docker compose logs gateway-public |
grep 'Public MCP tools'`; they come from the services' public tool files
(`var/mcp-tools/public/`).

Cutting an agent off, from fastest to most thorough: remove the connector in its app (or block its
tools there, in Claude's); take it out of admin-mcp's `MCP_CLIENTS` in `services/admin-mcp.yaml` and deploy (its
tokens are refused at once); remove its client from Dex, for `chatgpt`, `gemini` and `muse` by emptying its
callbacks in `.env` (its refresh tokens stop working). All of them: `docker compose stop admin-mcp`.

## Files and Google Drive

The files service (its own repository, `personal-hub-files`) keeps the bytes in the owner's
Google Drive; the admin app's Files screen (`/browse`) lists, uploads, opens, downloads,
deletes and restores them, through the file route behind login-check.

Connecting Drive, once:

1. Google Cloud console, the project of the Google login: enable the Google Drive API; Google
   Auth Platform → Data Access: add the scope `.../auth/drive` ("See, edit, create and delete
   all of your Google Drive files"; listed under "restricted scopes"). The hub needs full
   access to see files you add to its folder by hand (`drive.file`, `drive.item` and folders
   picked in Google's file picker were tried on 2026-12-13: none of them shows such files). The
   files service still works only inside its `personal-hub` folder.
2. Audience: "In production" (in "Testing" the connection stops after seven days). Publishing
   asks for the Branding page (app name, support email, developer contact) first. A restricted
   scope is used under Google's personal-use exception (you are the app's only user): no
   verification; the consent screen warns that Google has not verified the app (Advanced → Go
   to …, once), and the app is limited to 100 users. Your login to the hub (Dex) asks only for
   your email and is not affected.
3. Clients → Create client → Web application; authorized redirect URI
   `https://admin.<domain>/connections/callback` (the connections service's, for every
   provider). Production runs files with `FILES_STORAGE=google-drive` (`compose.production.yaml`).
4. Admin app → Connections: enter the Google Drive client (its id and secret), make a
   connection with the scope files asks for (full Drive access; files refuses a connection with
   less), connect (Google's consent screen), and grant it to files. The Files screen then shows
   the connected account.

Files you put into the hub's Drive folder by hand (in the Drive app or website), or move,
rename, trash or delete there, are picked up by the files service's hourly check of the folder;
"Check Drive now" on the Files screen runs it at once, and the screen shows when it last ran
and what it changed. A file moved out of the folder, or deleted for good in Drive, is deleted in
the hub and cannot be restored there (move it back into the folder in Drive; the next check
finds it). Google Docs, Sheets and the like have no file to keep and are left out, as are files
directly in `personal-hub/` (put them in a folder).

Locally files keeps the bytes on a disk volume instead, and the Files screen says so.

## Public links (shares)

The shares service (its own repository, `personal-hub-shares`) serves public links to files at
`https://share.<domain>/<token>`. The address needs a DNS record like the others (A and AAAA
to the server, DNS only; the wildcard certificate covers it) and `SHARE_HOST=share.<domain>`
in personal-hub's server `.env` (shares runs from the platform's `services/shares.yaml`).

- The owner makes links from an opened file on the Files screen ("Public link": 7 days, 30
  days or never); services make them for files they may read. The Shares screen (`/shares`) lists every link with who made it, its
  expiry and views, and revokes it.
- An HTML file opens as a page only through a link made for that: "Show as a page" beside the
  Public link choices, or `share_page` through an agent. Every other link downloads it. A new
  version is a new file put behind the same link (`share_page` with `replaces`); `end_share` ends
  a link. Claude Code asks the owner about every call of these tools and of `share_statement`,
  also in the modes that ask about nothing else.
- A leaked link: revoke it in the Shares screen; it answers 404 at once.
- Every link at once: `docker compose stop shares` in `/opt/personal-hub`.


## Notifications (notifier)

The notifier (its own repository, `personal-hub-notifier`; `contract/notifications.md`) sends
notifications to the owner's devices as Web Push. A device is an installed admin app that
allowed notifications on its Notifications screen.

- Whether they arrive: the Notifications screen's test button (or Claude's `notifier_send_test`),
  then the history: `SENT` means a device's push service accepted it; a delivery's error says why
  not. `HELD` waits for the quiet hours to end (22:00–07:00 Budapest unless changed there).
- A device that stopped getting them: turn notifications off and on again on it (a new
  subscription replaces the old one); a gone subscription (404, 410) is removed by itself.
- The VAPID key pair is in `var/services/notifier.env`; never make a new one by hand
  (every device would have to allow notifications again).

## Activities

The activities service (its own repository, `personal-hub-activities`; its README has the
steps) keeps the owner's activities: synced from Garmin every hour, their FIT files in the
shared `activities/` folder of files, names and descriptions kept the same on Strava and Ride
with GPS. The admin app's Activities screen (`/activities`) starts a sync, imports a Strava
export uploaded to files, and renames activities; Claude has the same through the
`activities_*` tools. The Garmin key and the Strava and Ride with GPS connections are on the
Connections screen (`/connections`, the connections service), granted to activities.

- **Garmin key:** a Personal API key lives at most a year. connections reminds you 14 and 2 days
  before the expiry entered with it; create a new key in Garmin Connect and replace the values
  of the key's connection.
- **Sync alerts:** "Garmin sync not running" (no sync for a day: is `activities-worker`
  running?) and "Garmin sync failing" (every sync of the last day failed: the reason is on the
  Activities screen).
- **Name changes:** a rename owed to Strava or Ride with GPS is sent, or dropped when the
  activity's copy is still not there a day after its start (it was never uploaded there). Failures
  keep retrying, so "Name changes not going out" alerts when the oldest owed rename has waited
  more than 26 hours: a site keeps failing (the worker's log says why) or is not connected.
- **Links:** every hour activities looks up Strava's copy of each new activity by start time and
  matches Ride with GPS's whole trip list to the activities without a trip. The gauge
  `activities_unlinked{target}` counts the activities over a day old that a site takes (Ride with
  GPS: all but virtual rides) with no link there. Its steady baseline is activities that were
  never uploaded, such as ones without a GPS track. "Activities missing a link" alerts when the
  count rises above the last day's lowest: Garmin stopped uploading there, or the links job keeps
  failing (the worker's log says why).
- **Summits and towns** of an activity come from the service explore (see "Explore" below), on its page and in the lines on
  Strava. While explore is down, or has not looked an activity up yet, its lines wait. Activities still reads the peaks and
  towns itself too, for the countries of `PEAK_COUNTRIES` in `var/services/activities.env`: only to compare the two for a
  while, then that goes. A country to add belongs in explore's settings.
- **On the site's map** (see "The site" below) the routes show once the owner switches that on, without name, date or sport. An
  activity marked "Not on my site's map" stays off it.
- **Weather:** each activity's weather is looked up once at Open-Meteo, right after it comes in. When that fails, the
  worker's log says why and it is tried again an hour later.
- **The hub's lines on Strava:** below the owner's description the hub can add lines of its own, for activities that
  started at `STRAVA_LINES_FROM` or later (`var/services/activities.env`, such as `2027-01-01T00:00:00+01:00`; without
  it there are none). Strava takes only whole descriptions, so first turn off every other app that writes there: it
  and the hub would wipe each other's lines. After a change recreate `activities` and `activities-worker`.
- **Strava** and **Ride with GPS:** each app's client (Strava: the Wornways app, callback domain
  `tkotosz.dev`; Ride with GPS: the hub's API client, redirect URI
  `https://admin.<domain>/connections/callback`) is entered on the Connections screen, connected
  there and granted to activities. A failing connection alerts ("Connection failing") and
  notifies.

## Health: weight, sleep, heart rate and calories

The health service (its own repository, `personal-hub-health`; its README has the details) keeps the
owner's weigh-ins, nights, daily heart rates, heart rate variability and calories burned from Garmin: the whole
history of each once, then the last 30 days every hour. The admin app's Health screen (`/weight`,
`/sleep`, `/heart`) shows them and starts a sync; Claude reads them with `get_weight` and
`get_sleep_and_heart`.

- **The Garmin key** is the one activities uses, on the Connections screen: grant it to health there.
  Without the grant, or with a key Garmin refuses, the owner gets one notification and the Health
  screen says what to do.
- **Something corrected or deleted in Garmin after more than 30 days** is not found by the hourly
  sync. Reading the whole history (the tool `health_sync` with `wholeHistory`) finds what was
  corrected, and a weigh-in that was deleted.
- **Weigh-ins from before Garmin had them** can be put straight into its table `weigh_ins` with `imported` true: the
  sync leaves those alone.

## Weather: the forecast

The weather service (its own repository, `personal-hub-weather`; its README has the details) keeps the forecast for the
places the owner added on the Weather screen (`/weather`): now, two days of hours and a week, from Open-Meteo every
hour. Home shows the first place in two widgets; Claude reads it with `get_weather`. The weather of activities is the
activities service's own.

- **When Open-Meteo does not answer,** the last forecast stays, and the screen says how old it is once it is over three
  hours. `weather_forecasts_failing` in its metrics counts the places whose last look failed.

## Explore: the countries, regions, towns and summits the owner has been to

The explore service (its own repository, `personal-hub-explore`; its README has the details) works out which countries,
regions and towns the owner was in and which summits they reached, from the activities (service activities) and the
photos (service photos), and keeps what the owner says of a place by hand. The admin app shows them on its Map screen
(`/map`), with the routes of the activities and the places to visit.

- **The first time** it reads the regions of each country from OpenStreetMap, one country a minute at most, and then
  looks up every activity and photo again. Until then a country is there without its regions, and the screen names the
  ones it waits for. Regions are read again after 30 days.
- **Towns** are read only for the countries in `TOWN_COUNTRIES` in `var/services/explore.env`, by their codes and with
  commas between them; then recreate `explore` and `explore-worker`. A country's towns are read right after its regions,
  and then everything is looked up again. Before adding a country, compare the number of its towns on the map with the
  official one (`TownLevels.php` in the service). Nothing in a repository may say which countries are set: that tells
  where the owner has been.
- **Summits** are read only for the countries in `PEAK_COUNTRIES` in `var/services/explore.env`, written like
  `TOWN_COUNTRIES` and as secret, and only once the owner was there: right after the country's regions. After a change
  recreate `explore` and `explore-worker`.
- **A summit the owner was never on** comes from a photo with a wrong position. They say so with "I was not there" on the
  summit's page, and can take it back there. A summit that an activity reached has no such button.
- **When the public Overpass server does not answer,** which is often, the regions, towns and summits it had stay, and it
  tries again after half an hour. Another server can be set as `OVERPASS_URL` in `var/services/explore.env`; then recreate
  `explore` and `explore-worker`.
- **Places to visit** (`/map/visit` in the admin app) are kept there too: spots with the videos that showed them, saved by
  the owner's agents. They are the owner's own data, unlike the rest of its database, which could be read again. A place
  is looked up by its name with Nominatim, OpenStreetMap's search, at most once a second; another server can be set as
  `NOMINATIM_URL` in `var/services/explore.env`; then recreate `explore`.
- **A route** is a place to visit with a line: from marked routes of OpenStreetMap (the same Overpass server), or from a
  GPX file at an address the owner or an agent gives. The service refuses addresses inside the hub's own network.
- **On the site's map** (see "The site" below) the countries, regions, towns and summits show once the owner switches that on.
- **When a reading fails,** the screen says so, and `explore_readings_failing` in its metrics counts them.
  `explore_countries_waiting` counts the countries whose regions are still to be read, `explore_towns` the towns it
  knows, and `explore_landmarks` the peaks and passes.

## Trips: the adventures, trips and trails

The trips service (its own repository, `personal-hub-trips`; its README has the details) keeps what the owner wrote and chose about
an adventure, and puts the rest together from the services activities, photos and explore each time one is opened. A trip is
several days in a row; a trail is a long marked way, done in many outings. The admin app's Adventures screen (`/adventures`)
shows them.

- **While activities or photos are down** no trip can be opened, and without photos the list does not show either (its covers
  come from there). Nothing is lost.
- **The first opening** of a trip takes longer: the photos of its days are looked through for suggestions, and the recordings of
  its activities are read for the heights. Both are kept.
- **Large pictures** are asked for from the photos service, which makes them from the originals. A photo without an original in
  the hub keeps its small one until it has.
- **Clips** are copies of videos that every browser plays, in `photos/clips/` of the hub's files. The container `photos-clips`
  makes them, one after the other: a video of half a minute takes about a minute or two, one in 4K longer. Videos longer than 15
  minutes get none. One that is stopped in the middle (a deploy) is made from its start about five minutes later. One that fails
  three times says so and is tried again when it is asked for again; why is in the container's log. One that Google Drive didn't
  take counts as failed too: make room there, then ask again. A video the disk has no room for (twice its size and 2 GB)
  waits and is looked at every hour; the log has a warning each time ("The clip of … waits").
  `docker compose stop photos-clips` in `/opt/personal-hub` stops only them: pictures and imports go on.
- **A trail's line** is a GPX file in the folder `trips/` of the hub's files: a track for each stage, a named waypoint for each
  stamping point, a height at every point. When its way changes, put the new file there and give it to the trail with
  `drawTrail`: the outings stay and are measured on the new line. Trails can't be shared.
- **A shared trip** is open to everyone who has its address, `https://share.<domain>/trip/<address>`. The owner shares it on its
  page and ends it there. Guests get a stored copy, which `trips-worker` makes again a few seconds after the trip is changed and
  every hour; while it is down they see the last one. Of a planned trip they see the plan, with its GPX files, until it is over
  and something was done on it. `trips_shared` in the metrics counts the trips that are shared.
- **On the owner's site** (see "The site" below): what the owner put there is a copy in tables of its own, which the public API
  reads; `trips-worker` makes it again as it does the shared trips. The addresses of its pictures begin with `SITE_BASE_URL`.
- **Every shared trip at once:** `docker compose stop trips` in `/opt/personal-hub`; the owner's own page is gone with it until
  it is started again.

## Food: meals, and the lunches from Teletál

The food service (its own repository, `personal-hub-food`; its README has the details) keeps the
lunches ordered from Teletál with their calories, nutrition, ingredients and allergens, for good, and
Teletál's menus of this week and the next four. It also keeps the other meals the owner tells, with a table
of foods of their own.

- **An order** comes from the mail in which Teletál confirms it: a rule in automations hands its text
  to `food_record_order`. A mail that is not understood in full is not kept, and the owner gets a
  notification; handing the same text over again, after a fix, is safe (an order is kept once).
- **The dishes** ordered are looked up one in 15 seconds at most. `food_dishes_to_look_up` in its
  metrics counts those still waiting; a few that Teletál has no page for wait a day at a time.
- **Meals** are entered on the admin app's Food page or told to Claude (`save_meal`). An ordered dish counts
  only once the owner says that they ate it: it waits for that on its day and the two after it. A rule can
  ask `food_lunch_to_tell` for today's lunch nobody told of, to remind them. The service asks no outside food
  database: Claude looks a new food up, and it is saved once the owner agrees with the values.
- **The menus** are read once a day. `food_menus_failing` says whether the last look failed; after a day
  the owner is told.

## Wornways videos

The wornways service (its own repository, `personal-hub-wornways`; its README has the steps)
renders Wornways replay videos of the owner's activities on the server, with the Wornways CLI at
a pinned release: it imports the shared `activities/` folder of files into the CLI's library
(every hour, on new activities, before each render), renders one video at a time in
`wornways-worker`, and keeps the videos in its own folder of files. The admin app's Videos
screen (`/videos`) follows renders, plays, downloads, shares, deletes and restores videos; its
Wornways screen (`/wornways`) is the whole editor, which makes a video on the device or here.
Claude renders, follows and deletes through the `wornways_*` tools (sharing through
`shares_create`).

- **CPU:** a render draws on several cores; `wornways-worker` may use 2 of the
  server's 6 (`cpus` in `compose.production.yaml`; elsewhere 4). A 40 s recap takes about a minute on 6 cores of the
  development machine; on 1 core, two and a half (the server's own timing is still to measure).
- **One release of Wornways** in both: the admin app has the editor of one release, the service
  the CLI of one. While they differ, the editor's "Render in the background" is off. Deploy a new
  Wornways in both together.
- **The cache volume** (`wornways-cache`: the library, map tiles, the render in progress) may be
  emptied at any time: the library is imported again from files on the next sync.
- **A render that failed** shows its reason on the Videos screen (for example "nothing matches
  the filters").

## The site

The owner's public site (its own repository, `personal-hub-site`) runs at the bare domain, `https://<domain>`: a small
server without a login, a database or secrets (`services/site.yaml`). What it shows is what the owner put on it in the
admin app: adventures and trips still to come (name, sentence, month and rough length, nothing else) from trips, the
map's routes from activities and its places from explore, each a copy in a table of its own, read through gateway-public.

- **DNS, once:** an A and an AAAA record for the bare domain, the same values as `api`, DNS only. The certificate covers
  it already, and the server's `.env` needs no new line ("A new setting" below).
- **A new version** is a pull request with three things: `SITE_VERSION` in `versions.env`, then
  `bin/site-queries <version>`, which brings the saved queries of that version (the header of the script says how it
  keeps those of the version before), and what its release notes ask for. The checks fail when the queries are not
  those of the version, or when one asks for something the public schemas don't have.
- **A new public field goes live first,** with the version of the service that has it; the site that reads it comes in
  the next deploy.
- **Going back** is the same with the older version, `bin/site-queries` included.
- **Trying a checkout:** `make dev service=site`, then `bin/site-queries dev` puts its queries where the local gateway
  finds them within 5 seconds. Don't commit those: `git checkout -- platform/gateways/public/operations` and
  `git clean -f platform/gateways/public/operations` take them away again.
- **Search engines** stay away until the opening: the proxy adds `X-Robots-Tag: noindex` to every answer of the
  site's address, with the middleware `noindex@file` on its five routes: `site` (`services/site.yaml`), `site-api`
  (`compose.yaml`), `trips-pictures` and `trips-clips` (`services/trips.yaml`) and `inventory-gear` (`services/inventory.yaml`). The
  site's `robots.txt` lets crawlers in all the same: one that is kept out never reads the `noindex`, and may list an
  address somebody linked to.
- **The day of the opening,** in this order:
  1. Look at what is there: `curl -s -o /dev/null -D - https://<domain>/` says `x-robots-tag: noindex`, and so do
     `/graphql`, a picture of an adventure, a clip and a picture of a kit. `https://<domain>/robots.txt` has no `Disallow: /`.
  2. One pull request: `INDEXED: "true"` among the settings in `services/site.yaml`, and `noindex@file` taken off the
     five routes. `bin/check-composition` refuses one without the other. The middleware itself stays in
     `infra/proxy/middlewares.yaml`: the proxy restarts before the containers do, and a route that still names it
     would answer 404 until its container is new.
  3. Deploy, then look again: no `x-robots-tag` on the five, `robots.txt` names the sitemap, and
     `https://<domain>/sitemap.xml` lists the pages.
  4. Only then give the sitemap's address to the search engines (Google Search Console, Bing Webmaster Tools).

  Closing it again is the same change turned around. What is listed by then goes when the crawlers come by the next
  time, so `robots.txt` has to keep letting them in.
- **When the public API is down,** or a service behind it, visitors get "Unexpected error." and nothing about which
  service or why: that is in the service's own log and in the trace of the request. The site's pages open with
  their general titles and without the adventures. A question a page asks may be answered by the browser's own copy
  for a minute, so something taken off is gone within that minute.
- **Limits** at the proxy, for each address that asks: `/graphql` 20 a second and 60 at once (`compose.yaml`),
  `/pictures/` 30 and 150 (`services/trips.yaml`), everything else of the site the same (`services/site.yaml`). Clips,
  here and on shared trips, have 50 and 300 of their own, as a player asks for many small parts, and at most 6 under way
  for one visitor: a whole clip that nobody reads keeps a thread of trips (`make clip-routes-check`). A page that needs more at once shows it as answers with status 429.
  Over IPv6 one visitor is a /64 network, and the proxy sees them on its network `edge` (`compose.production.yaml`).
  Set the AAAA record once that runs, and look at the proxy's log then: `ClientHost` of an IPv6 visitor is their own
  address. An address of a Docker network there means that they all share one limit.
- **Taking it off the internet:** `docker compose stop site` in `/opt/personal-hub`; its address answers 404. What the
  public API gives is there still: single things are taken off in the admin app.

## A new setting

`bin/server-env` never overwrites the server's `.env`. When a change adds a variable to
`.env.example`, add it to `/opt/personal-hub/.env` on the server by hand before deploying
that change (generate secrets there, for example `openssl rand -hex 16`). Locally `make setup`
(also part of `make up`) adds it to `.env` with the example's value; a new secret needs a
real value there by hand.

A setting production can work out needs no line on the server: the site's address is
`${SITE_HOST:-${DOMAIN:?}}` wherever a service file needs it, `site.localhost` from `.env` locally and
the bare domain in production. So never put `SITE_HOST` into the server's `.env`, unless the site is to
answer at another address. After pulling this locally, run `make up`: it adds the line, makes the
certificate again and restarts the proxy, which would otherwise keep its old files and answer 404 on
the routes that name something new in them (`bin/restart-proxy`).

## Service tokens

The platform's services that tell callers apart (files, shares) check tokens made from
`SERVICE_TOKEN_SECRET` (architecture, section 5; `contract/files.md`). On the server:

- **Once**, before the first deploy that has them (in `/opt/personal-hub`, values for `.env`):
  ```sh
  secret=$(openssl rand -hex 32)
  owner=$(printf 'personal-hub:owner' | openssl dgst -sha256 -hmac "$secret" -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
  printf 'SERVICE_TOKEN_SECRET=%s\nOWNER_TOKEN=owner.%s\n' "$secret" "$owner" >> .env; unset secret owner
  ```
  (after that deploy, `bin/service-token owner` prints the same `OWNER_TOKEN`).
- **A service's token:** `bin/services` writes it; `bin/service-token <name>` prints it.
- **A new secret** (if it leaked): a new `SERVICE_TOKEN_SECRET`, `OWNER_TOKEN` from
  `bin/service-token owner`, `bin/services` (the services' tokens and secret),
  `docker compose up -d`.

## Changing a secret

Edit `/opt/personal-hub/.env` on the server, then `docker compose up -d` (Compose recreates
the containers whose settings changed). Also update `.env.production` on the development
machine if a script uses the value. The database passwords cannot be changed this way: the
roles were created with them when the database volume was first made.
