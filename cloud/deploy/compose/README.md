# hypequery on Docker Compose

Postgres, the web app, the executor and, for a public instance, a proxy that
gets the certificates. One machine, Docker with Compose 2.20 or newer.

The full guide is in [`docs/self-hosting`](../../docs/self-hosting/README.md).

## Try it with sample data

```bash
./setup.sh --demo
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

That builds the images from this checkout. Once a version is released,
`docker compose up -d` pulls them.

Open http://localhost:3000 and sign in as `demo@example.com` with the password
`setup.sh` printed. The demo has a ClickHouse with a small SaaS's tenants,
users, events and subscriptions, and a project already connected to it.
Drafting the data model with the assistant needs an Anthropic API key: add
`ANTHROPIC_API_KEY` to `web.env` and run `docker compose up -d` again.

## Run it for your team

Point two DNS records at the machine: the app's host, and a wildcard for
your projects on a different domain (or a different branch of the same one).

```bash
./setup.sh --app-host analytics.example.com --customer-domain customers.example.net
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

This builds the images too, until a version is released.

Open https://analytics.example.com and create the first account. It becomes
the owner.

## What `setup.sh` writes

It runs once and never overwrites. Every secret is generated on your machine.

| File | Read by | Holds |
| --- | --- | --- |
| `.env` | Compose | The port, the two hosts, which profiles run, the image tag |
| `postgres.env` | Postgres | Its password and the executor role's password |
| `web.env` | web | The database URL, the session secret, the sealing public key, optional settings |
| `executor.env` | executor | Its database URL and the sealing private key |
| `shared.env` | web and executor | Which private ClickHouse hosts are allowed |
| `clickhouse.env` | the demo's ClickHouse | Its password (`--demo` only) |

Back these files up with the database. `executor.env` holds the only key that
opens saved ClickHouse credentials: lose it and every connection must be
entered again.

## Day to day

```bash
docker compose ps                 # every service should be healthy
docker compose logs -f web        # start-up says what it did, and why if it stopped
docker compose pull && docker compose up -d   # upgrade
```

Each service keeps its last 50 MB of logs (`x-logging` in
`docker-compose.yml`), so they cannot fill the disk Postgres is on. A stop or
an upgrade gives the app and the executor 40 seconds to finish what they are
running.

To build the images from this checkout instead of pulling them:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```
