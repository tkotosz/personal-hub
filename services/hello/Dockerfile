# hello: FrankenPHP serves HTTP; the same image runs migrations and the outbox relay.
FROM dunglas/frankenphp:1.14.1-php8.5-alpine AS base
RUN install-php-extensions pdo_pgsql apcu opcache sockets pcntl intl zip opentelemetry amqp gmp
COPY --from=composer:2.11.3 /usr/bin/composer /usr/bin/composer
ENV APP_ENV=prod SERVER_NAME=":8080" COMPOSER_ALLOW_SUPERUSER=1
WORKDIR /app

FROM base AS dev
# Used for scaffolding and tests: source and sdk are mounted, dependencies include dev tools.
ENV APP_ENV=dev

FROM base AS prod
# The shared package (Compose passes sdk/php as the "sdk" build context).
COPY --from=sdk . /sdk
COPY composer.json composer.lock symfony.lock ./
RUN composer install --no-dev --no-scripts --no-autoloader --prefer-dist --no-progress
COPY . .
RUN composer dump-autoload --no-dev --classmap-authoritative \
 && bin/console cache:warmup \
 && chown -R www-data:www-data var /data/caddy /config/caddy
COPY Caddyfile /etc/frankenphp/Caddyfile
USER www-data
EXPOSE 8080
HEALTHCHECK --interval=5s --retries=20 CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
