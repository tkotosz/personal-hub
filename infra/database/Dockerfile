# The platform's PostgreSQL: the official PostGIS image (PostgreSQL 18, Debian) with pgvector, so
# a service may use PostGIS and vector search (the brain uses both, with unaccent and pg_trgm).
# The PostGIS image's own init script is removed: on a new volume it would make a
# `template_postgis` database and put PostGIS and the tiger geocoder into `postgres`. Extensions
# go only into the databases that ask for them (bin/add-extensions), as the superuser.
FROM postgis/postgis:18-3.6
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-18-pgvector \
 && rm -rf /var/lib/apt/lists/* \
 && rm /docker-entrypoint-initdb.d/10_postgis.sh
