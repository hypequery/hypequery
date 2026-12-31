---
title: "Open source and enterprise"
description: "What the open-source hypequery app includes, what an enterprise licence adds, and how to add a licence key."
---

<!-- Written from cloud/docs/self-hosting/licence.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

You can run hypequery in production without paying or asking. An enterprise
licence adds features that security and compliance teams ask for.

## What you get

| | Open source | Enterprise |
| --- | --- | --- |
| Data models, releases and rollback | Yes | Yes |
| The assistant, with your own Anthropic key | Yes | Yes |
| Dashboards, chat and embeds for your customers | Yes | Yes |
| REST API, MCP server, React hooks | Yes | Yes |
| Customer isolation, permission sets, row policies | Yes | Yes |
| Single sign-on, with any OpenID Connect provider | Yes | Yes |
| Owner, Admin, Developer and Analyst roles | Yes | Yes |
| Dashboard tags, to organise and find dashboards | Yes | Yes |
| Limit dashboards to groups of members, by tag | Existing limits stay in force | Yes |
| Limit datasets to groups of members | Existing limits stay in force | Yes |
| Request logs and usage | Yes | Yes |
| Usage limits set by us | None | None |
| Audit log in the app, `audit.list` in the API and CLI | Events are recorded | Yes |
| Audit log export, as CSV or NDJSON | No | Yes |
| Support | GitHub issues | By agreement |

Everything that keeps your customers' data apart is open source, and so is
every sign-in provider.

Audit events are recorded on every instance and kept for 400 days, so a
licence added later shows the history you already have.

## Limit dashboards to groups

Members put tags on dashboards from the dashboards list, and filter the list
by them. With a licence, an Owner or Admin can also make groups of members,
under **Settings › Groups**, and limit a tag to one or more of them, under
**Settings › Dashboard tags**:

- A shared dashboard with a limited tag is open only to the tag's groups, to
  whoever made the dashboard, and to Owners and Admins. To anyone else it
  doesn't exist.
- With several limited tags on a dashboard, a person needs access to each one.
  Adding a tag never lets more people in.
- Only an Owner or Admin can take a limited tag off a dashboard, or open the
  tag to everyone again. A copy of a dashboard keeps its tags.
- Deleting a group leaves its tags limited.
- Private dashboards stay private to whoever made them.

This decides which of your team see a dashboard, not who can query its data. To
limit the data, limit its datasets. Keeping one customer's data apart from
another's is separate, and open source.

## Limit datasets to groups

With a licence, an Owner or Admin can limit a dataset in a project to one or
more groups, under **Settings › Dataset access**. Then only members of those
groups, and Owners and Admins, can use it. To anyone else it doesn't exist:

- Chat, dashboards, the API explorer, their MCP connector, the CLI and the
  `/v1` API don't list it, and a query on it is refused as an unknown dataset.
  So is a query that reaches it through a join from another dataset.
- A tile about it on a shared dashboard says they don't have access, without
  naming the dataset.
- Their own older chats that used it stop opening, and request logs leave its
  requests out.
- They can't open drafts, old versions or the model's source in that project,
  and they aren't shown its business context, because those can describe any
  dataset.
- They can't publish to that project or roll it back, in the app, from the CLI
  or with a management token. Otherwise they could publish a dataset that reads
  the same data another way.

Roles, groups and limits are read on every request, so taking someone out of a
group works at once, in chats already open too. Datasets without a limit are
used as before.

### What it doesn't do

A limit covers what people do in hypequery with their own sign-in:

- **Deploy keys** aren't members, so a pipeline keeps publishing whoever made
  its key. Someone who can merge to the branch it deploys can still change the
  model, so review those changes. Only Owners and Admins can create a deploy
  key, and releases are in the audit log.
- Anyone with their own ClickHouse sign-in, or the repository the model is
  kept in, has what those give them.
- **API keys** aren't members, so a key can still query a limited dataset. Only
  Owners and Admins can create one. Embedded chat and your customers' access
  keep their own rules, and don't change.
- A dashboard's title and text are its author's words, and are shown as
  written.

If nobody using this project should reach some data, give it a ClickHouse user
that can't read it.

### When a dataset is renamed or replaced

A limit remembers its dataset's name and tables, and applies to every version,
rollbacks included:

- Under a new name with the same tables, or the same name with new tables, it
  stays limited.
- Any other dataset that reads all the same tables is limited too. One that
  reads only some of the tables a limited SQL dataset does is not.
- If neither the name nor the tables are found, hypequery can't tell what the
  dataset became. Every dataset added since the limit was made is then closed
  to the people it keeps out, and **Settings › Dataset access** says so. Limit
  the dataset that replaced it, then open the old limit.

Deleting a group, or taking away the last one, leaves the dataset limited to
Owners and Admins until one of them opens it to everyone.

## Get a licence

[Contact us](https://hypequery.com/contact-us?topic=enterprise) for a licence,
or for a trial key. One key covers every instance you run under the agreement,
staging included.

## Add the key

```bash
# web.env
HYPEQUERY_EE_LICENSE_KEY=hq_ee_…
```

Then `docker compose up -d`. The log says what it found:

```
[hypequery] Enterprise licence lic_… (Acme) is valid through 2027-12-31.
```

The key is checked on your machine against a public key in the image, so an
instance with no route to the internet can be licensed. A key that was cut
short or changed stops the start, with the reason in the log.

Owners and Admins see the licence, and what it turns on, under
**Settings › Licence**.

## When a licence ends

1. From 30 days before, Owners and Admins see a notice in the app.
2. For 14 days after the last day, enterprise features stay on.
3. Then they turn off. Nothing else changes: the instance keeps running, and
   no data is deleted.

Limited dashboards and datasets stay limited. Owners and Admins can still take
people out of groups, delete groups, take a dataset or tag away from a group,
and open either to everyone. Making groups, adding to them, and limiting tags
and datasets need a licence.

To renew, replace the key and run `docker compose up -d`.

## Telemetry

An instance with a licence key sends [telemetry](/docs/self-hosting/telemetry) with the
licence's id. An agreement can allow it to be turned off; ask when you get the
key. An instance that can't reach us keeps all its features.

## The code

Enterprise code is in this repository, in `ee/` and `apps/web/src/ee/`, under
its [own licence](https://github.com/hypequery/hypequery/blob/main/cloud/ee/LICENSE): you may read it, and change it for
development and testing, but production use needs an agreement. The rest is
Apache-2.0.
