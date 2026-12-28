---
title: "Upgrades and backups"
description: "Back up, restore and upgrade a self-hosted hypequery instance, and rotate its keys."
---

<!-- Written from cloud/docs/self-hosting/upgrades-and-backups.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

## Back up

Two things, together:

1. **Postgres**: projects, published models, members, keys, request logs.

   ```bash
   docker compose exec -T postgres pg_dump -U hypequery -Fc hypequery > hypequery-$(date +%F).dump
   ```

2. **The env files** beside `docker-compose.yml`. `executor.env` holds the
   only key that opens saved ClickHouse credentials, and `web.env` the keys
   for the web service's own secrets and for embed tokens. A database backup
   without them restores everything except the ability to connect: every
   ClickHouse connection would have to be entered again.

Your data in ClickHouse is not hypequery's to back up.

## Restore

On a machine with the same env files. `--wait` matters: a new database takes a
few seconds to accept connections.

```bash
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U hypequery -d hypequery --clean --if-exists < hypequery-2026-12-12.dump
docker compose up -d
```

If `pg_restore` reports an error, stop and fix it before the last step: the web
service would otherwise start on an empty database. On a machine where it is
already running, `docker compose stop web executor` first.

## Upgrade

```bash
docker compose exec -T postgres pg_dump -U hypequery -Fc hypequery > before-upgrade.dump
docker compose pull
docker compose up -d
docker compose logs web | grep hypequery
```

### Releases

Each release has an `app-v<version>` tag and notes on
[GitHub](https://github.com/hypequery/hypequery/releases). The first are
release candidates, which only their own tag names: set
`HYPEQUERY_IMAGE_TAG=1.0.0-rc.0`, say, in `.env`. From `1.0.0` on you can leave
it unset.

The image tag `1` follows the latest release of major version 1. The web
service brings the database up to date as it starts and says so
(`Database migrations are up to date.`); if a migration fails it stops with
the reason and the previous schema is left in place.

Migrations only go forward. To go back to an older release, restore the
backup taken before the upgrade.

A new major version is never pulled by `docker compose pull`. Its release
notes say what to do first.

### Hearing about new releases

When a newer release is out, Admins see a dot on their account button and an
**Update to …** link to its notes in the menu. Nothing updates by itself.

Once a day the web service reads this repository's release tags from
`api.github.com` to find out. The request says nothing about your instance.
Release candidates are only offered to an instance that runs one. If GitHub
can't be reached, nothing is shown and nothing breaks.
`UPDATE_CHECK_ENABLED=false` in `web.env` turns it off.

### Running migrations yourself

Set `HYPEQUERY_AUTO_MIGRATION_DISABLED=true` in `web.env` if schema changes
must go through your own process. Before each upgrade, from `cloud/` in a
checkout of the release you are moving to, after `pnpm install`:

```bash
DATABASE_URL=postgresql://… pnpm --filter @hypequery-app/web db:migrate
```

Then grant the executor's role `SELECT` on any table new to
`packages/execution-contract/src/executor-tables.ts`. With automatic
migration on, the web service does both.

## Verifying an image

Release images are built from `main` by the repository's `app-images.yml`
workflow and signed with its identity, with no key
for anyone to keep. To check one before you run it:

```bash
cosign verify ghcr.io/hypequery/hypequery-web:1 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/hypequery/hypequery/\.github/workflows/app-images\.yml@refs/heads/main$'
```

The same for `hypequery-executor`. Each image also carries a build
provenance attestation and an SBOM (`docker buildx imagetools inspect
<image> --format '{{ json .Provenance }}'`).

## Building the images yourself

To run your own changes, or a commit between releases, build from the
checkout instead of pulling:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

The web image takes a few minutes and about 6 GB of memory to build.

## Rotate keys

### The sealing key pair (ClickHouse credentials)

1. Generate a pair:

   ```bash
   PRIVATE=$(openssl genpkey -algorithm X25519 -outform DER | base64 | tr -d '\n')
   PUBLIC=$(echo "$PRIVATE" | base64 -d | openssl pkey -inform DER -pubout -outform DER | base64 | tr -d '\n')
   ```

2. In `executor.env`, put the new private key **first** in
   `HYPEQUERY_SEALING_PRIVATE_KEYS`, keeping the old one after a comma.
   `docker compose up -d executor`.
3. In `web.env`, set `HYPEQUERY_SEALING_PUBLIC_KEY` to the new public key.
   `docker compose up -d web`.
4. Credentials saved from now on use the new pair. An existing one moves when
   its connection is saved again. Remove the old private key once none is
   left on it.

### The web service's secrets key

Add a higher version after a comma: `HYPEQUERY_WEB_SECRETS_KEYS=1:<old>,2:<new>`.
The highest version writes; older ones stay readable while they are listed.

### Embed token signing keys

Add a key to the `EMBED_TOKEN_SIGNING_KEYS` map and set
`EMBED_TOKEN_CURRENT_KEY_ID` to its id. Keep the old key in the map until the
tokens it signed have expired.

### The executor token and database passwords

`HYPEQUERY_EXECUTOR_TOKEN` must match in `web.env` and `executor.env`: change
both, then `docker compose up -d`. The Postgres passwords in `postgres.env`
are read only when the database volume is first created; to change one, use
`ALTER ROLE … PASSWORD` in Postgres and update the URLs in `web.env` and
`executor.env`.

## If a key is lost

| Lost | Effect |
| --- | --- |
| `HYPEQUERY_SEALING_PRIVATE_KEYS` | Saved ClickHouse credentials can't be opened. Enter each connection again |
| `HYPEQUERY_WEB_SECRETS_KEYS` | Stored identity-provider client secrets and refresh tokens can't be read. Enter them again |
| `EMBED_TOKEN_SIGNING_KEYS` | Outstanding embed tokens stop working. New ones are issued with a new key |
| `BETTER_AUTH_SECRET` | Everyone is signed out, and sign-ins and MCP connections in progress have to start again |
