# What is read from query history

If the ClickHouse user you connect can read `system.query_log`, the app can
learn from past queries: which tables are joined, how measures are usually
counted, which filters are common. This is on by default, and the connect step
says so. An Admin can turn it off in Settings › Connection or Data Model ›
Query history, and that choice stays when the connection changes.

## What is stored

Never a query's text. Each query is reduced to a shape: literals become `?`,
comments go, aliases are replaced. A query is dropped entirely when it matches
a personal-data pattern, or contains SQL or names the reader doesn't
recognise. What is kept, on the draft, is:

- the shape and its hash;
- counts, join keys, aggregate calls and filter shapes.

No literal values, exception text or account names are kept. Distinct accounts
are counted with hashes that are thrown away afterwards.

One exception: a value from a short known list (at most 30 values, such as a
status) can be kept in a simple query, if the column isn't sensitive and the
[example-value setting](./assistant-sample-policy.md) allows it.

## How it is read

Only when someone asks for an inspection in a draft, never on a page load. One
inspection reads at most 250 completed `SELECT`s from the last 30 days that
touch the connection's databases, within eight seconds and with limits on
memory and rows read. If the grant is missing or a limit is reached, the
inspection is skipped. The app never changes grants.

## How it is used

As a hint. A filter seen in 95% of queries is reported as a pattern, not a rule,
and history never passes a check or publishes a measure. Draft chat gets the
counts and patterns, without shapes or hashes. Chat on the published model gets
nothing.

## When it is cleared

When the setting or the list of technical accounts changes, when the connection
changes, when the next inspection replaces it, or when the draft is deleted.
Turning it off can't recall what earlier conversations already sent.
