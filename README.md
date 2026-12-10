# personal-hub

A small personal platform: private apps behind one login, plus public data where an app
wants it, on Docker Compose. This repository is the platform; services live in their own
repositories (the example: [personal-hub-hello](https://github.com/tkotosz/personal-hub-hello)).

How it fits together, and the rules every service follows: [docs/architecture.md](docs/architecture.md).

## Run it locally

Needs Docker with Compose, `make`, `openssl` and [mkcert](https://github.com/FiloSottile/mkcert)
(with its CA installed: `mkcert -install`).

```sh
make up        # creates .env (secrets, local login) and certificates, builds, starts
```

Then open https://admin.localhost and log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from
`.env`. Grafana is at https://grafana.localhost.

## Checks

```sh
make lint              # PHPStan, TypeScript
make contract-verify   # services against the contract, committed schemas
make e2e               # the whole flow in a real browser
```
