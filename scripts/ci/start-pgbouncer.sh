#!/usr/bin/env bash
# Start PgBouncer in transaction mode on :6432 in front of the Postgres on
# :5432, as the CI postgres job's pooler variant uses it. The driver must work
# through it: no session state outlives a transaction, no named statements.
set -euo pipefail

if ! command -v pgbouncer >/dev/null; then
  SUDO=$([ "$(id -u)" = 0 ] && echo "" || echo sudo)
  $SUDO apt-get update -qq
  $SUDO apt-get install -y -qq pgbouncer postgresql-client
  $SUDO systemctl stop pgbouncer 2>/dev/null || true
fi

dir="${RUNNER_TEMP:-/tmp}/pgbouncer"
mkdir -p "$dir"
cat > "$dir/pgbouncer.ini" <<INI
[databases]
* = host=${POSTGRES_HOST:-127.0.0.1} port=${POSTGRES_PORT:-5432}

[pgbouncer]
listen_addr = ${PGBOUNCER_LISTEN_ADDR:-127.0.0.1}
listen_port = 6432
auth_type = trust
auth_file = $dir/userlist.txt
pool_mode = transaction
max_client_conn = 200
default_pool_size = 10
ignore_startup_parameters = extra_float_digits,options
logfile = $dir/pgbouncer.log
pidfile = $dir/pgbouncer.pid
unix_socket_dir =
INI
echo '"postgres" ""' > "$dir/userlist.txt"
if [ "$(id -u)" = 0 ]; then chown -R postgres "$dir"; su postgres -s /bin/sh -c "pgbouncer -d $dir/pgbouncer.ini"; else pgbouncer -d "$dir/pgbouncer.ini"; fi

for _ in $(seq 1 20); do
  if pg_isready -h 127.0.0.1 -p 6432 >/dev/null 2>&1; then exit 0; fi
  sleep 0.5
done
cat "$dir/pgbouncer.log"
exit 1
