---
title: "ClickHouse on a private network"
description: "Let a self-hosted hypequery instance reach a ClickHouse server on your own network, and the user to give it."
---

<!-- Written from cloud/docs/self-hosting/clickhouse.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

hypequery connects to your ClickHouse over its HTTP interface (port 8123, or
8443 with TLS). Give it a user that can only read.

## The rule

By default the executor connects only to public addresses. A hostname that
resolves to a private address is refused, when the connection is saved and
again on every query, so a DNS change can't redirect it later.

To reach a ClickHouse on your own network, list it in `shared.env`, which
both the web service and the executor read:

```bash
# By name: the host exactly as you type it into the connection form.
HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS=clickhouse.internal.example.com,ch-2.internal.example.com
# Or by address range.
HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES=10.20.0.0/16
```

Then `docker compose up -d`. Up to 64 entries each.

Some addresses are never allowed, whatever is listed: link-local addresses
(`169.254.0.0/16` and `fe80::/10`, which carry every cloud's instance
metadata service), multicast and reserved ranges. Listing `0.0.0.0/0` does
not open them.

List the narrowest thing that works. Anyone who can save a connection in the
app can point the executor at any host you allow.

## ClickHouse on the same machine

A ClickHouse running on the Docker host is not `localhost` from inside the
executor's container. Either:

- put it on the Compose file's `backend` network and allow its service name, as the demo does
  (`HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS=clickhouse`); or
- have it listen on the Docker bridge address and allow that address.

## The ClickHouse user

A dedicated user with `readonly = 2` and `SELECT` on the databases you want
to model is enough:

```sql
CREATE USER hypequery IDENTIFIED BY '…' SETTINGS readonly = 2;
GRANT SELECT ON analytics.* TO hypequery;
GRANT SELECT ON system.tables TO hypequery;
GRANT SELECT ON system.columns TO hypequery;
GRANT SELECT ON system.parts TO hypequery;
```

The connection form checks these grants and shows the statement for any that
are missing. The password is encrypted with the executor's key as it is
saved; the web service can't read it back.

## ClickHouse Cloud and TLS

Use the `https://…:8443` endpoint. A ClickHouse Cloud service is public, so
it needs no allowlist entry; add the machine's outbound address to the
service's IP access list.
