# Every task the project has; CI calls the same targets.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
RUN := docker compose run --rm --no-TTY
# Runs an npm script in one Node project folder: $(call npm,<folder>,<script>)
npm = docker run --rm -u $(HOST_UID):$(HOST_GID) -e npm_config_cache=/tmp/npm -v $(CURDIR)/$(1):/app -w /app node:26.15.0-alpine sh -c 'npm ci -s --no-audit --no-fund && npm run -s $(2)'
NODE_PROJECTS := contract/tools

.PHONY: setup up down dev dev-stop logs ps lint test compose-schema contract-verify diagram e2e gateway-client-check public-gateway-check clip-routes-check restart-proxy-check site-queries-check server-env deploy grafana-push

setup: ## Create .env with secrets and local TLS certificates
	bin/setup

up: setup ## Start the platform (published images, versions.env) and the apps switched on; service=<app> switches one on
	$(if $(service),bin/app on $(service))
	bin/restart-proxy
	docker compose up -d --build --wait database message-broker
	bin/services
	docker compose up -d --build --wait
	$(MAKE) compose-schema

down: ## Stop everything (data volumes are kept); service=<app> stops one app and switches it off
	$(if $(service),bin/app off $(service) && bin/compose-schema,docker compose down)

dev: ## Run a service's checkout in place of its published version: service=<name> [checkout=<folder>]
	bin/dev $(service) $(checkout)

dev-stop: ## Back to the published version: service=<name>
	bin/dev --stop $(service)

logs: ## Follow the logs of all containers
	docker compose logs -f

ps:
	docker compose ps

lint: ## Static analysis: TypeScript (services and the admin app have their own checks in their repositories)
	$(foreach project,$(NODE_PROJECTS),$(call npm,$(project),lint) &&) true

test: ## Unit tests of the Node projects (contract-tools: label checks, the diagram)
	$(foreach project,$(NODE_PROJECTS),$(call npm,$(project),test) &&) true

compose-schema: ## Compose the gateways' supergraphs from the running services (var/supergraph/)
	docker compose build -q contract-tools
	bin/compose-schema

contract-verify: ## Check every running service against the contract
	docker compose build -q contract-tools
	bin/compose-schema verify

diagram: ## Draw the platform as it runs into var/diagram/index.html (bin/diagram --app <folder> adds an app)
	docker compose build -q contract-tools
	bin/diagram

# The browsers' image goes with the playwright-core in package.json.
e2e: export PLAYWRIGHT_VERSION = $(shell sed -nE 's/.*"playwright-core": *"([0-9.]+)".*/\1/p' tests/e2e/package.json)
e2e: ## Browser check of the platform, with a tiny fixture subgraph
	docker compose build -q contract-tools
	FIXTURE_SERVICE_TOKEN=$$(bin/service-token fixture) docker compose --profile tools up -d --build --wait fixture-subgraph
	bin/compose-schema
	$(RUN) --build e2e; status=$$?; \
	docker compose --profile tools rm -sf fixture-subgraph >/dev/null; bin/compose-schema >/dev/null; exit $$status

gateway-client-check: ## Isolated check that the gateways tell the services which client calls (x-hub-client); needs only Docker
	node tests/gateway-client/check.mjs

public-gateway-check: ## Isolated check of the public API as in production (saved queries only, errors that tell nothing) and of the proxy's compression and noindex; needs only Docker
	node tests/public-gateway/check.mjs

clip-routes-check: ## Isolated check of the clips' routes and limits at the proxy; needs only Docker
	node tests/clip-routes/check.mjs

restart-proxy-check: ## Isolated check of bin/restart-proxy; needs only Node
	node tests/restart-proxy/check.mjs

site-queries-check: ## Isolated check of bin/site-queries; needs only Node
	node tests/site-queries/check.mjs

# --- Production (docs/operations.md); values come from the git-ignored .env.production ---

server-env: ## Create the server's .env once (never overwrites it)
	bin/server-env

deploy: ## Bring production to what main says: start the Deploy action and follow it
	bin/deploy

grafana-push: ## Upload infra/grafana/ dashboards and alert rules to Grafana Cloud
	bin/grafana-push
