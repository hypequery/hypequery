# Self-hosting hypequery

hypequery runs on one machine with Docker Compose: Postgres, the web app, the
executor that queries ClickHouse, and a proxy. Your ClickHouse stays where it
is; hypequery connects to it.

- [Configuration reference](./configuration.md)
- [DNS and the proxy](./proxy-and-dns.md)
- [Sign-in and email](./sign-in-and-email.md)
- [ClickHouse on a private network](./clickhouse.md)
- [Upgrades, backups and key rotation](./upgrades-and-backups.md)
- [Telemetry](./telemetry.md)

## What you need

- A Linux machine with 2 CPUs and 4 GB of memory, Docker, and Compose 2.20 or
  newer.
- A ClickHouse the machine can reach, and a read-only user on it.
- For a public instance: two DNS names (below), and ports 80 and 443 open.
- For the assistant (drafting a data model, chat): an Anthropic API key.

## A first look, with sample data

```bash
git clone --depth 1 https://github.com/hypequery/hypequery.git
cd hypequery/cloud/deploy/compose
./setup.sh --demo
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

This builds the images from the checkout, which takes several minutes and
about 6 GB of memory. Once a version is released, `docker compose up -d` pulls
them instead ([releases](./upgrades-and-backups.md#releases)).

Open http://localhost:3000 and sign in as `demo@example.com` with the password
`setup.sh` printed. The demo's project is connected to a ClickHouse holding a
small SaaS's tenants, users, events and subscriptions.

From there you draft a data model with the assistant (add `ANTHROPIC_API_KEY`
to `web.env`, then `docker compose up -d`), or deploy one you wrote with
`npx hypequery deploy`. Publishing it gives the project its API, its MCP
server and its embeds, at `http://demo.projects.localhost:3000`.

Browsers resolve `*.localhost` to this machine on their own. Other tools may
not: with curl, add `--resolve demo.projects.localhost:3000:127.0.0.1`.

## A public instance

hypequery serves two kinds of traffic on separate origins:

- **the app**, where your team signs in: one host, such as
  `analytics.example.com`;
- **each project's endpoints**, which your customers' browsers and agents
  call: `{project}.customers.example.net`, one host per project under a
  wildcard.

The app's host must not be on or under the customer domain. Keeping them
apart means a page served to your customers can never read your team's
session. A separate registered domain is best; a different branch of the same
one (`app.example.com` and `*.customers.example.com`) works.

1. Create two DNS records pointing at the machine: `analytics.example.com`
   and `*.customers.example.net`.
2. Run:

   ```bash
   ./setup.sh --app-host analytics.example.com --customer-domain customers.example.net
   docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
   ```

   That builds the images from the checkout. Once a version is released,
   `docker compose up -d` pulls them.

3. Open `https://analytics.example.com`. The first account created becomes
   the owner. Then set [who else may sign up](./sign-in-and-email.md).

The bundled proxy (Caddy) gets a certificate for the app's host when it
starts, and one for each project's host the first time it is visited. To use
your own proxy or load balancer, see [DNS and the proxy](./proxy-and-dns.md).

## What happens when it starts

The web service prints each step with a `[hypequery]` prefix, and stops with
the reason if one fails:

1. It checks its settings, and lists every problem at once.
2. It brings the database up to date. Two copies starting together take turns.
3. It grants the executor's database role read access to the eight tables it
   needs, and nothing else.
4. It creates what `HYPEQUERY_INIT_*` asks for, if anything
   ([configuration](./configuration.md#headless-init)).
5. It says whether [telemetry](./telemetry.md) is on, and starts the
   scheduler that runs retention.

## How it is put together

| Service | What it does | Reachable from |
| --- | --- | --- |
| `web` | The app, and every project's API, MCP server and embeds | The proxy only (it listens on loopback) |
| `executor` | Runs queries against ClickHouse. The only service that can read a saved ClickHouse credential | `web` only |
| `postgres` | Projects, models, members, request logs, audit events | `web` and `executor` only |
| `caddy` | TLS for both origins | The internet |

A ClickHouse credential is encrypted in the web service with a public key
and can be opened only with the private key in `executor.env`. The web
service never holds it.

## What is free, and what needs a licence

Everything that makes your customers' data safe is open source under
Apache-2.0: models, publishing, chat, dashboards, every embed, tokens,
permission sets, row policies, the tenant connector, API keys, request logs,
organisations, roles and every sign-in provider. There are no usage limits.

A paid licence (`HYPEQUERY_EE_LICENSE_KEY` in `web.env`) adds the features in
[`apps/web/src/ee`](../../apps/web/src/ee/README.md), starting with reading
and exporting the audit log. Audit events are recorded on every instance, so
a licence added later shows the whole history. If a licence lapses, those
features turn off and nothing else changes.

Would you rather we ran it? [Tell us](https://hypequery.com/contact-us?topic=hosting).

## Support

Community support, on GitHub issues, for the latest minor release. Report a
vulnerability to security@hypequery.com, not in an issue.
