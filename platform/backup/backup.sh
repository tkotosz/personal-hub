#!/bin/sh
# Backs up the platform: every database on the database server, its roles, and the settings
# files mounted under /settings, packed into one tar archive, encrypted with age to
# BACKUP_AGE_RECIPIENT (only the matching private key, kept off the server, can read it), and
# copied to BACKUP_TARGET with rclone.
#
#   backup.sh        every day at 03:30 UTC (after the daily purge), forever: the container's job
#   backup.sh now    once, then exit; on the server: docker compose exec backup backup.sh now
#
# Settings (environment): PGHOST, PGUSER, PGPASSWORD (the database superuser),
# BACKUP_AGE_RECIPIENT, BACKUP_TARGET (an rclone destination, for example
# r2:personal-hub-backups, or a folder), and rclone's own RCLONE_CONFIG_<REMOTE>_* variables.
# MESSAGE_BROKER_URL (optional): each backup's end is told to the hub (backup.run.finished).
set -eu

log() {
  line=$(printf '{"time":"%s","level":"%s","msg":"%s"%s}' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "${3:-}")
  echo "$line"
  # Run by `docker compose exec`, this output goes to the terminal only; the line is also
  # written to the container's main process, so it reaches the container's log (and the
  # "Backup missing" alert). Run by the daily loop, both are the same and it is written once.
  if [ "$(readlink /proc/$$/fd/1)" != "$(readlink /proc/1/fd/1)" ] && [ -w /proc/1/fd/1 ]; then
    echo "$line" > /proc/1/fd/1
  fi
}

# Tells the hub how the backup went: backup.run.finished (contract/events.md). A broker that does
# not take it changes nothing about the backup.
announce() { # <FINISHED or FAILED> [<bytes>]
  [ -n "${MESSAGE_BROKER_URL:-}" ] || return 0
  event=$(printf '{"specversion":"1.0","id":"%s","source":"backup","type":"backup.run.finished","subject":"%s","time":"%s","datacontenttype":"application/json","actor":"system","data":{"status":"%s","bytes":%s}}' \
    "$(cat /proc/sys/kernel/random/uuid)" "$name" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "${2:-null}")
  timeout 20 amqp-publish --url="$MESSAGE_BROKER_URL" --exchange=events --routing-key=backup.run.finished \
    --content-type=application/cloudevents+json --persistent --body="$event" \
    || log warning "the end of the backup was not announced"
}

backup_once() {
  name="personal-hub-$(date -u +%Y-%m-%dT%H%M%SZ)"
  # A step that fails ends this process (set -e): the event is sent on the way out.
  trap 'announce FAILED' EXIT
  work=$(mktemp -d)
  mkdir "$work/$name"

  pg_dumpall --globals-only --file="$work/$name/globals.sql"
  databases=$(psql --no-align --tuples-only --dbname=postgres \
    --command="SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname")
  for database in $databases; do
    pg_dump --format=custom --dbname="$database" --file="$work/$name/$database.dump"
  done
  if [ -d /settings ]; then
    cp -R /settings "$work/$name/settings"
  fi

  tar -C "$work" -cf - "$name" | age --recipient "$BACKUP_AGE_RECIPIENT" --output "$work/$name.tar.age"
  rclone copyto "$work/$name.tar.age" "$BACKUP_TARGET/$name.tar.age"

  bytes=$(wc -c < "$work/$name.tar.age")
  rm -rf "$work"
  log info "backup uploaded" ",\"file\":\"$name.tar.age\",\"bytes\":$bytes,\"databases\":\"$(printf "%s" "$databases" | tr "\n" " ")\""
  trap - EXIT
  announce FINISHED "$bytes"
}

seconds_until_next_run() {
  now=$(date -u +%s)
  next=$(date -u -d "$(date -u +%Y-%m-%d) 03:30:00" +%s)
  if [ "$next" -le "$now" ]; then next=$((next + 86400)); fi
  echo $((next - now))
}

if [ "${1:-}" = now ]; then
  backup_once
  exit 0
fi

log info "backups run daily at 03:30 UTC"
while true; do
  sleep "$(seconds_until_next_run)"
  # A separate process, so a failing step stops that backup (set -e) but not this loop.
  if ! "$0" now; then
    log error "backup failed"
  fi
done
