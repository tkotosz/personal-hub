# Backs up the platform's databases and settings to the backup bucket (Cloudflare R2),
# encrypted with age. The PostgreSQL image's pg_dump matches the database server.
FROM postgres:18.7-alpine
# amqp-publish (rabbitmq-c-utils) sends the event that tells how a backup went.
RUN apk add --no-cache age rclone rabbitmq-c-utils
# rclone's settings come from RCLONE_CONFIG_<REMOTE>_* variables; there is no config file.
ENV RCLONE_CONFIG=/dev/null
COPY backup.sh /usr/local/bin/backup.sh
ENTRYPOINT ["backup.sh"]
