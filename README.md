# personal-hub

A small personal platform: private apps behind one login, plus public data where an app
wants it, on Docker Compose. This repository is the composition: configuration, the contract
and the end-to-end checks. Everything with its own build lives in its own repository and runs here
from published images (`versions.env` has the versions, `services/` how each runs): the
platform services ([files](https://github.com/tkotosz/personal-hub-files),
[shares](https://github.com/tkotosz/personal-hub-shares)), the
[admin app](https://github.com/tkotosz/personal-hub-admin) and the apps (for example
[activities](https://github.com/tkotosz/personal-hub-activities)).

How it fits together, and the rules every service follows: [docs/architecture.md](docs/architecture.md).

## Run it locally

Needs Docker with Compose, `make`, `openssl` and [mkcert](https://github.com/FiloSottile/mkcert)
(with its CA installed: `mkcert -install`).

```sh
make up        # creates .env (secrets, local login) and certificates, starts, composes
```

Then open https://admin.localhost and log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from
`.env`. Grafana is at https://grafana.localhost. `make up service=site` adds the public
[site](https://github.com/tkotosz/personal-hub-site) at https://site.localhost.

## Checks

```sh
make lint              # TypeScript (the contract tools)
make contract-verify   # running services against the contract
make e2e               # the whole flow in a real browser
```
