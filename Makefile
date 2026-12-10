# Every task the project has; CI calls the same targets.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
RUN := docker compose run --rm --no-TTY
# Runs an npm script in one Node project folder: $(call npm,<folder>,<script>)
npm = docker run --rm -u $(HOST_UID):$(HOST_GID) -e npm_config_cache=/tmp/npm -v $(CURDIR)/$(1):/app -w /app node:26.15.0-alpine sh -c 'npm ci -s --no-audit --no-fund && npm run -s $(2)'
NODE_PROJECTS := contract/tools frontends/admin
# The shared PHP package is tested in the hello-dev image (same PHP and extensions).
SDK := docker run --rm -u $(HOST_UID):$(HOST_GID) -e COMPOSER_HOME=/tmp/composer -v $(CURDIR)/sdk/php:/sdk -w /sdk personal-hub/hello-dev sh -c

.PHONY: setup up down logs ps test lint compose-schema contract-verify e2e

setup: ## Create .env with secrets and local TLS certificates
	bin/setup

up: setup ## Build and start the whole platform
	docker compose up -d --build --wait

down: ## Stop everything (data volumes are kept)
	docker compose down

logs: ## Follow the logs of all containers
	docker compose logs -f

ps:
	docker compose ps

test: ## Run every test suite (service tests use the running database)
	$(SDK) 'composer install -q --no-progress && vendor/bin/phpunit'
	$(RUN) hello-dev sh -c 'composer install -q --no-progress && vendor/bin/phpunit'

lint: ## Static analysis: PHPStan and TypeScript
	$(SDK) 'composer install -q --no-progress && vendor/bin/phpstan analyse --no-progress --memory-limit=512M'
	$(RUN) hello-dev sh -c 'composer install -q --no-progress && vendor/bin/phpstan analyse --no-progress --memory-limit=512M'
	$(foreach project,$(NODE_PROJECTS),$(call npm,$(project),lint) &&) true

compose-schema: ## Compose the gateways' supergraphs from the running services and update contract/schema
	$(RUN) --build contract-tools compose

contract-verify: ## Check every service against the contract and the committed schema snapshots
	$(RUN) --build contract-tools verify

e2e: ## Browser check: log in, publish a greeting, read it publicly, find its events and one trace
	$(RUN) --build e2e
