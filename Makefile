# Every task the project has; CI calls the same targets.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
RUN := docker compose run --rm --no-TTY
# The shared PHP package is tested in the hello-dev image (same PHP and extensions).
SDK := docker run --rm -u $(HOST_UID):$(HOST_GID) -e COMPOSER_HOME=/tmp/composer -v $(CURDIR)/sdk/php:/sdk -w /sdk personal-hub/hello-dev sh -c

.PHONY: setup up down logs ps test lint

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

