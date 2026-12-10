# Every task the project has; CI calls the same targets.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)

.PHONY: setup up down logs ps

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
