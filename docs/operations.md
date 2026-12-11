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
services running on the server and picked up within 10 seconds. If composition fails, the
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

## A new setting

`bin/server-env` never overwrites the server's `.env`. When a change adds a variable to
`.env.example`, add it to `/opt/personal-hub/.env` on the server by hand before deploying
that change (generate secrets there, for example `openssl rand -hex 16`), and to the local
`.env` of every development machine.

## Changing a secret

Edit `/opt/personal-hub/.env` on the server, then `docker compose up -d` (Compose recreates
the containers whose settings changed). Also update `.env.production` on the development
machine if a script uses the value. The database passwords cannot be changed this way: the
roles were created with them when the database volume was first made.
