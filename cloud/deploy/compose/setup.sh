#!/bin/sh
# Writes a new instance's env files: its secrets, its keys and where it is
# served. Run once. It never overwrites a file, because a lost key can't be
# made again.
#
#   ./setup.sh
#       One machine. The app at http://localhost:3000 and each project at
#       http://{slug}.projects.localhost:3000.
#
#   ./setup.sh --app-host analytics.example.com --customer-domain customers.example.net
#       A public instance behind the bundled proxy, which gets the
#       certificates. Point analytics.example.com and *.customers.example.net
#       at this machine first.
#
#   --demo        adds a ClickHouse with sample data, and an account and a
#                 project already connected to it.
#   --own-proxy   with the two hosts: your proxy terminates TLS and forwards
#                 both to 127.0.0.1:3000, keeping the Host header.
#   --port N      the loopback port the app is published on (default 3000).
set -eu
cd "$(dirname "$0")"

app_host=""
customer_domain=""
port=3000
own_proxy=false
demo=""

refuse() {
  echo "$1" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --app-host|--customer-domain|--port) [ -n "${2:-}" ] || refuse "$1 needs a value." ;;
  esac
  case "$1" in
    --app-host) app_host="$2"; shift 2 ;;
    --customer-domain) customer_domain="$2"; shift 2 ;;
    --port) port="$2"; shift 2 ;;
    --own-proxy) own_proxy=true; shift ;;
    --demo) demo=demo; shift ;;
    -h|--help) sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) refuse "Unknown option: $1" ;;
  esac
done

if [ -n "$app_host" ] && [ -z "$customer_domain" ]; then
  refuse "Give --app-host and --customer-domain together."
elif [ -z "$app_host" ] && [ -n "$customer_domain" ]; then
  refuse "Give --app-host and --customer-domain together."
elif [ "$own_proxy" = true ] && [ -z "$app_host" ]; then
  refuse "--own-proxy needs --app-host and --customer-domain."
fi
for host in "$app_host" "$customer_domain"; do
  case "$host" in
    *[!A-Za-z0-9.-]*) refuse "Give a host name alone, such as analytics.example.com, not \"$host\"." ;;
  esac
done
case "$port" in
  *[!0-9]*|0*|??????*) refuse "--port must be a number from 1 to 65535, not \"$port\"." ;;
esac
[ "$port" -le 65535 ] || refuse "--port must be a number from 1 to 65535, not \"$port\"."

for file in .env postgres.env web.env executor.env shared.env clickhouse.env; do
  if [ -e "$file" ]; then
    echo "$file exists: this instance is already set up. Nothing was changed." >&2
    exit 1
  fi
done

if [ -n "$app_host" ]; then
  case "$app_host" in
    "$customer_domain"|*".$customer_domain")
      refuse "The app's host must not be on or under the customer domain: projects and the app are separate origins." ;;
  esac
  app_url="https://$app_host"
  if [ "$own_proxy" = true ]; then proxy=own; else proxy=caddy; fi
else
  # Browsers leave port 80 out of the Host header.
  suffix=":$port"
  if [ "$port" = 80 ]; then suffix=""; fi
  app_url="http://localhost$suffix"
  customer_domain="projects.localhost$suffix"
  proxy=none
fi

if command -v node >/dev/null 2>&1; then
  generated=$(node generate-env.mjs "$app_url" "$customer_domain" "$port" "$proxy" $demo)
else
  generated=$(docker run --rm -i node:22-alpine node --input-type=module - "$app_url" "$customer_domain" "$port" "$proxy" $demo < generate-env.mjs)
fi

umask 077
printf '%s\n' "$generated" | awk '
  /^#### / { file = $2; next }
  file != "" { print > file }
'

echo "Wrote the env files: .env, postgres.env, web.env, executor.env and shared.env${demo:+, clickhouse.env}."
echo "Back them up with the database: executor.env holds the key that opens saved ClickHouse credentials."
echo
if [ "$proxy" = caddy ]; then
  echo "DNS records to create, both pointing at this machine:"
  echo "  $app_host"
  echo "  *.$customer_domain"
  echo
fi
if [ "$proxy" = own ]; then
  echo "Forward $app_host and *.$customer_domain to 127.0.0.1:$port, keeping the Host header."
  echo
fi
echo "Start it:   docker compose up -d"
echo "  or, to run this checkout rather than a release:"
echo "            docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build"
echo "Then open:  $app_url"
if [ -n "$demo" ]; then
  echo
  echo "Sign in as demo@example.com. Its password, made for this instance:"
  echo "  $(sed -n 's/^HYPEQUERY_INIT_USER_PASSWORD=//p' web.env)"
  echo "The assistant drafts the data model with Claude: add ANTHROPIC_API_KEY to web.env to use it."
fi
