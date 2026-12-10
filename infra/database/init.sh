#!/usr/bin/env sh
# Runs once, when the database volume is created: one database and one role per service.
# Each role owns its database and may connect only to it.
set -eu

create() {
  name=$1 password=$2
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<SQL
CREATE ROLE "$name" LOGIN PASSWORD '$password';
CREATE DATABASE "$name" OWNER "$name";
REVOKE CONNECT ON DATABASE "$name" FROM PUBLIC;
GRANT CONNECT ON DATABASE "$name" TO "$name";
SQL
}

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -c 'REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;'
create identity "$IDENTITY_DB_PASSWORD"
# Services get theirs with bin/add-service.
