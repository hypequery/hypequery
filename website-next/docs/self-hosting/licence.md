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
by them. With a licence, an Owner or Admin can also make groups of members and
limit a tag to one or more groups, under **Settings › Dashboard tags**:

- A shared dashboard with a limited tag is open only to the tag's groups, to
  whoever made the dashboard, and to Owners and Admins. To anyone else it
  doesn't exist.
- With several limited tags on a dashboard, a person needs access to each one.
  Adding a tag never lets more people in.
- Only an Owner or Admin can take a limited tag off a dashboard, or open the
  tag to everyone again. A copy of a dashboard keeps its tags.
- Deleting a group leaves its tags limited.
- Private dashboards stay private to whoever made them.

This decides which of your team see a dashboard. It is not data-level security:
anyone who can use chat can still ask about the same datasets. Keeping one
customer's data apart from another's is separate, and open source.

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

Limited dashboards stay limited. Owners and Admins can still take people out of
groups, delete groups, and open a tag to everyone. Making groups, adding to
them and limiting tags need a licence.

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
