# Operations

How the production server is run. Design decisions are in [architecture.md](architecture.md).

## The server

- One server; the platform lives in `/opt/personal-hub`, a clone of this repository with the
  deployed commit checked out.
- SSH only as `deploy`, with a key; root login and passwords are off. The `deploy` user is in
  the `docker` group and may use `sudo`.
- Services live in `/opt/services/<name>/` (their `compose.yaml` and `.env`), one folder each;
  `/opt/services` belongs to `deploy` (created once: `sudo install -d -o deploy -g deploy
  /opt/services`).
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

1. Merge to `main`. GitHub Actions builds `tkotosz/personal-hub-admin` and
   `…-contract-tools` and pushes them to Docker Hub tagged with the commit.
2. `make deploy` on the development machine. It waits for those images, checks the commit out
   on the server, and runs `bin/server-update` there: sets `IMAGE_TAG`, pulls, runs
   `docker compose up -d --wait`, and restarts the containers whose configuration files
   (Dex, gateways, collector, broker) changed since the previous deploy, because Compose
   does not notice a changed file that a container mounts.

Every deploy ends with `bin/compose-schema`: the gateways' supergraphs are composed from the
services running on the server and picked up within 10 seconds (gateway-mcp is restarted when
the admin API changed, as it checks its tools at start). If composition fails, the
deploy fails and the gateways keep the previous schema. Dashboard or alert changes in
`infra/grafana/` need `make grafana-push`.

To go back to an earlier commit: on the server, `git checkout --detach <commit>`, set
`IMAGE_TAG=<commit>` in `.env`, `docker compose pull && docker compose up -d --wait`. Database
migrations do not run backwards by themselves.

## Looking at it

- Grafana Cloud: logs of every container, metrics, traces, the Platform dashboards, alerts.
- On the server: `docker compose ps`, `docker compose logs -f <container>`, `free -m`,
  `docker stats --no-stream`.
- The message broker's management UI is not published in production. Use its command line
  instead: `docker compose exec message-broker rabbitmqctl list_queues`.
- The broker keeps its users, permissions and exchanges in the `message-broker` volume, in
  a folder named after its node, `rabbit@message-broker` (the fixed `hostname` in
  `compose.yaml`; a changed hostname starts an empty node). If they are ever lost, run
  `bin/add-service <name> /opt/services/<name>/.env` for each service, then
  `docker compose up -d` in `/opt/services/<name>` (it runs the service's migrations, which
  declare its exchanges, and picks up the new password).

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
dumps every database on the database server, adds the settings files (`/opt/personal-hub/.env`
and `/opt/services/*/`), packs them into one archive, encrypts it with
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
- A backup now, for example before a risky change: `docker compose exec backup backup.sh now`
  (inside the running container, so its log line counts for the alert).
- On the development machine, `bin/backup-fetch` lists the backups and
  `bin/backup-fetch latest` (or a file name) downloads and decrypts one into
  `var/backups/<name>/`: `globals.sql` (the roles), one `<database>.dump` per database, and
  `settings/`.

### Restoring

**One database, onto the running server** (data lost or damaged), for example hello's:

```sh
bin/backup-fetch latest                       # on the development machine
scp -i ~/.ssh/personal-hub-deploy var/backups/<name>/hello.dump deploy@<server>:/tmp/
# on the server, in /opt/personal-hub: stop the service, replace the database's contents, start it
(cd /opt/services/hello && docker compose stop hello hello-worker)
docker compose cp /tmp/hello.dump database:/tmp/hello.dump
docker compose exec database pg_restore -U postgres --clean --if-exists --no-owner --role=hello -d hello /tmp/hello.dump
(cd /opt/services/hello && docker compose start hello hello-worker)
```

To fetch back only some rows, restore the dump into a throwaway local PostgreSQL instead and
copy them over by hand.

**The whole server** (lost or replaced), onto a server prepared like the current one (the
`deploy` user, Docker, a clone of this repository in `/opt/personal-hub`):

1. `bin/backup-fetch latest` on the development machine.
2. Copy `settings/personal-hub.env` to the server as `/opt/personal-hub/.env` (mode 600),
   and each `settings/services/<name>/` to `/opt/services/<name>/`.
3. `make deploy`: the platform starts with empty volumes, created with the passwords from the
   restored `.env`.
4. For each service: `bin/add-service <name> /opt/services/<name>/.env` on the server
   (creates its database role and broker user again, with new passwords written into its env
   file), restore its dump as above, then `make deploy` in the service's repository.
5. Restore the identity provider's database (`identity.dump`, role `identity`) the same way,
   then `docker compose restart identity`: logins and sessions continue.
6. Point the DNS records at the new server if its address changed.

## Keeping secrets out of git

Three checks stop a secret before it becomes public: the gitleaks pre-commit hook on the
development machine (`bin/setup` turns it on), and on GitHub secret scanning with push
protection, which refuses a push that contains a known kind of token. Secrets live only in
the git-ignored `.env` files and in the repository's Actions secret `DOCKERHUB_TOKEN`.

## Services

A service is deployed from its own repository (`make deploy` there): its CI builds its image,
the deploy copies its `compose.yaml` to `/opt/services/<name>/`, creates its database and
broker user once (`bin/add-service`, settings in `/opt/services/<name>/.env`), starts it on
the platform's network and runs `bin/compose-schema`. In that folder, `docker compose ps`,
`logs` and `restart` work as for the platform.

## Claude

Claude reaches the private data through gateway-mcp at `https://admin.<domain>/mcp`, beside
the admin app's `/graphql` (architecture, section 5).

Connecting it, once per Claude account: in the Claude app, Settings → Connectors → Add custom
connector. URL `https://admin.<domain>/mcp`; under Advanced settings, OAuth Client ID `claude`
and no secret. Then Connect: Google login, then Dex's "Grant access". The connector works in
the Claude apps and in Claude Code logged in with the same account. Each tool can then be set
to always allowed, needs approval, or blocked.

Which tools it offers: `docker compose logs gateway-mcp | grep 'MCP tools'` (and `left out`
for the tools whose service is not composed). A tool is added with a `.graphql` file in
`platform/gateways/mcp/tools/` and a deploy.

Cutting Claude off, from fastest to most thorough: block its tools or remove the connector in
the Claude app; `docker compose stop gateway-mcp`; remove the `claude` client from
`platform/identity/config.production.yaml` and deploy (its refresh tokens stop working).

## Files and Google Drive

The files service (its own repository, `personal-hub-files`) keeps the bytes in the owner's
Google Drive; the admin app's Files screen (`/browse`) lists, uploads, opens, downloads,
deletes and restores them, through the file route behind login-check.

Connecting Drive, once:

1. Google Cloud console, the project of the Google login: enable the Google Drive API; Google
   Auth Platform → Data Access: add the scopes `.../auth/drive.file` and `.../auth/drive.item`; Audience: "In production"
   (in "Testing" the connection stops after seven days). Publishing asks for the Branding page
   (app name, support email, developer contact) first.
2. Clients → Create client → Web application; authorized redirect URI
   `https://admin.<domain>/drive/callback`. Its id goes into personal-hub's server `.env` as
   `GOOGLE_DRIVE_CLIENT_ID` (the admin app's "Connect Google Drive"), the id and secret into
   the files service's `.env` (`GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, with
   `FILES_STORAGE=google-drive`); `docker compose up -d` in both folders.
3. Admin app → Files → "Connect Google Drive": Google's consent screen, then back to the
   Files screen, which shows the connected account.

Files put into Drive by hand (in the Drive app or website) are invisible to the hub, even in its
own folders (scope `drive.file`, checked 2026-12-13). "Add from Drive" (Google's file picker)
brings them in; it needs, once:

1. Google Cloud console, the same project: enable the **Google Picker API**.
2. APIs & Services → Credentials → Create credentials → API key; edit it: API restrictions →
   restrict to the Google Picker API; Application restrictions → Websites →
   `https://admin.<domain>/*`.
3. Its key as `GOOGLE_PICKER_API_KEY`, and the project's **number** (Cloud console → the
   project's dashboard, "Project number"; not the project id) as `GOOGLE_PROJECT_NUMBER`, in
   personal-hub's server `.env`; `docker compose up -d admin`.

Files screen → choose the folder → "Add from Drive" → pick files or folders: files join that
folder under their Drive names, moved into the hub's folder in Drive where Drive allows
(otherwise they stay where they are); a folder's files join under its name, left in place.
Picking the hub's own folder, `personal-hub`, grants all of it: the Files screen then says "the
whole hub folder is granted" and offers "Scan Drive", which registers files added there by hand
as far as Google lets the hub see them (the connection asks for scopes `drive.file` and
`drive.item`; add both under Data Access). Google Docs, Sheets and the like have no file to keep and are refused. A folder
of the hub that holds files added by hand cannot be deleted from the hub (Drive refuses; the
Files screen says which folder): move or delete those files in Drive first. Locally (disk
storage) there is no button. The picker has not been tried against the real Google yet: if the
browser console reports a blocked address, the Content-Security-Policy in
`frontends/admin/nginx/security-headers.inc.template` needs it.

Locally files keeps the bytes on a disk volume instead, and the Files screen says so.

## Public links (shares)

The shares service (its own repository, `personal-hub-shares`) serves public links to files at
`https://share.<domain>/<token>`. The address needs a DNS record like the others (A and AAAA
to the server, DNS only; the wildcard certificate covers it) and `SHARE_HOST=share.<domain>`
in personal-hub's server `.env` and in shares' `.env` (`/opt/services/shares/.env`).

- The owner makes links from the Files screen ("Share": 7 days, 30 days or never) or through
  Claude (`shares_create`, which the Claude app asks about each time); services make them for
  files they may read. The Shares screen (`/shares`) lists every link with who made it, its
  expiry and views, and revokes it.
- A leaked link: revoke it in the Shares screen; it answers 404 at once.
- Every link at once: `docker compose stop shares` in `/opt/services/shares`.

## A new setting

`bin/server-env` never overwrites the server's `.env`. When a change adds a variable to
`.env.example`, add it to `/opt/personal-hub/.env` on the server by hand before deploying
that change (generate secrets there, for example `openssl rand -hex 16`). Locally `make setup`
(also part of `make up`) adds it to `.env` with the example's value; a new secret needs a
real value there by hand.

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
- **A service's token:** `bin/add-service` writes it; `bin/service-token <name>` prints it.
- **A new secret** (if it leaked): a new `SERVICE_TOKEN_SECRET`, `OWNER_TOKEN` from
  `bin/service-token owner`, `docker compose up -d`; then every service's `SERVICE_TOKEN` (and
  the secret in the env files of files and shares) again with `bin/add-service`, and each
  service restarted.

## Changing a secret

Edit `/opt/personal-hub/.env` on the server, then `docker compose up -d` (Compose recreates
the containers whose settings changed). Also update `.env.production` on the development
machine if a script uses the value. The database passwords cannot be changed this way: the
roles were created with them when the database volume was first made.
