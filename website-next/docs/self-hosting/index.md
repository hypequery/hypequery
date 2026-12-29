---
title: "Run hypequery yourself"
description: "Run the open-source hypequery app on your own machine with Docker Compose, from a demo on your laptop to a public instance."
---

<!-- Written from cloud/docs/self-hosting/README.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

hypequery runs on one machine with Docker Compose: Postgres, the web app, the
executor that queries ClickHouse, and a proxy. Your ClickHouse stays where it
is; hypequery connects to it.

- [Configuration reference](/docs/self-hosting/configuration)
- [DNS and the proxy](/docs/self-hosting/proxy-and-dns)
- [Sign-in and email](/docs/self-hosting/sign-in-and-email)
- [ClickHouse on a private network](/docs/self-hosting/clickhouse)
- [Upgrades, backups and key rotation](/docs/self-hosting/upgrades-and-backups)
- [Telemetry](/docs/self-hosting/telemetry)
- [Open source and enterprise](/docs/self-hosting/licence)

## What you need

- A Linux machine with 2 CPUs and 4 GB of memory, Docker, and Compose 2.20 or
  newer.
- A ClickHouse the machine can reach, and a read-only user on it.
- For a public instance: two DNS names (below), and ports 80 and 443 open.
- For the assistant (drafting a data model, chat): an Anthropic API key. Without
  one you add datasets by hand from your tables, or deploy them from code.

## A first look, with sample data

```bash
git clone --depth 1 https://github.com/hypequery/hypequery.git
cd hypequery/cloud/deploy/compose
./setup.sh --demo
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

This builds the images from the checkout, which takes several minutes and
about 6 GB of memory. Once a version is released, `docker compose up -d` pulls
them instead ([releases](/docs/self-hosting/upgrades-and-backups#releases)).

Open http://localhost:3000 and sign in as `demo@example.com` with the password
`setup.sh` printed. The demo's project is connected to a ClickHouse holding a
small SaaS's tenants, users, events and subscriptions.

From there you draft a data model with the assistant (add `ANTHROPIC_API_KEY`
to `web.env`, then `docker compose up -d`), or
[deploy one from code](#deploying-a-model-from-code). Publishing it gives the project its API, its MCP
server and its embeds, at `http://demo.projects.localhost:3000`.

Browsers resolve `*.localhost` to this machine on their own. Other tools may
not: with curl, add `--resolve demo.projects.localhost:3000:127.0.0.1`.

## Deploying a model from code

A model written with the hypequery SDKs is deployed with the CLI. Sign it in to
your own instance first; without `--cloud-url` it signs in to hypequery Cloud.
From the repository that holds the model:

```bash
npx --yes --package=@hypequery/cli hypequery login --cloud-url http://localhost:3000
npx --yes --package=@hypequery/cli hypequery deploy analytics/cloud.ts
```

Use your app's address instead of `http://localhost:3000` on a public instance.
On a machine without a browser, add `--device` to `login` and open the address
it prints on any machine that can reach the app. An instance at
`http://localhost:3000` answers only on its own machine, so forward the port
first: `ssh -L 3000:localhost:3000 <the machine>`. In a repository
with `@hypequery/cli` installed, `npx hypequery` is enough; elsewhere npm
resolves that name to a different package.

Deploying a model makes the project code-managed: its model changes only
through deploys, and it has no chat. Dashboards, the API, the MCP server and
the embeds work the same.

To check the MCP server, create an API key under **API keys** with the
`mcp:invoke` scope, set it as `HYPEQUERY_API_KEY`, and run:

```bash
npx --yes --package=@hypequery/cli hypequery mcp --self-test --url http://demo.projects.localhost:3000/mcp
```

## Embedding in your product

Once a model is published, your own app can show each customer its data. From
a repository where the CLI is signed in to your instance:

```bash
npx --yes --package=@hypequery/cli hypequery customer-access set-mode --mode minted --yes
npx --yes --package=@hypequery/cli hypequery customer-access create-key --mode minted --yes
npx --yes --package=@hypequery/cli hypequery permission-sets create --name customers --label Customers --datasets '"*"' --yes
npx --yes --package=@hypequery/cli hypequery customer-access prove --tenant-id 7
```

`create-key` prints the server key once: your backend uses it to mint a token
for each signed-in user, naming the customer they belong to and the permission
set. `prove` runs a query as one customer, then checks that the same query
without one is refused; put one of your own customers' ids in place of `7`. In the app, all of this is under **Customer access**.

Then add each origin your pages run on, port included, under **Customer access
› Where your app runs**. A page on any other origin can't show the embed.

[`@hypequery/embed`](https://github.com/hypequery/hypequery/blob/main/cloud/packages/embed/README.md) puts it in a page, and
[`examples/embed-next`](https://github.com/hypequery/hypequery/blob/main/cloud/examples/embed-next/README.md) is a running
example. Point both at your instance: the embed is at
`http://localhost:3000/embed/demo` and tokens come from
`http://demo.projects.localhost:3000/embed/tokens`, or the matching addresses
on a public instance.

The default view opens on a chat, which needs `ANTHROPIC_API_KEY`. Without a
key, use `view: "dashboard"` to show one dashboard on its own.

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
   the owner. Then set [who else may sign up](/docs/self-hosting/sign-in-and-email).

The bundled proxy (Caddy) gets a certificate for the app's host when it
starts, and one for each project's host the first time it is visited. To use
your own proxy or load balancer, see [DNS and the proxy](/docs/self-hosting/proxy-and-dns).

## What happens when it starts

The web service prints each step with a `[hypequery]` prefix, and stops with
the reason if one fails:

1. It checks its settings, and lists every problem at once.
2. It brings the database up to date. Copies starting together take turns
   at this and the next two steps.
3. It grants the executor's database role read access to the eight tables it
   needs, and nothing else.
4. It creates what `HYPEQUERY_INIT_*` asks for, if anything
   ([configuration](/docs/self-hosting/configuration#headless-init)).
5. It says whether [telemetry](/docs/self-hosting/telemetry) and the
   [update check](/docs/self-hosting/upgrades-and-backups#hearing-about-new-releases) are
   on, and starts the scheduler that runs them and retention.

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

An [enterprise licence](/docs/self-hosting/licence) adds reading and exporting the audit log,
and limiting dashboards and datasets to groups of members.
Audit events are recorded on every instance, so a licence added later shows the
whole history. When a licence ends those features turn off, after 14 days'
grace, and nothing else changes: dashboards and datasets already limited stay
limited.

Would you rather we ran it? [Tell us](https://hypequery.com/contact-us?topic=hosting).

## Support

Community support, on GitHub issues, for the latest minor release. Report a
vulnerability to security@hypequery.com, not in an issue.
