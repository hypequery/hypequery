# Example values sent to the assistant

When a project reads your ClickHouse schema it also takes a few example values
from each column. You see them all. The setting **Example values sent to the
assistant** decides which of them the model provider sees. It is on the
connection screen during setup, and in Settings › Connection. Owners and Admins
can change it.

| Mode | The model sees |
| --- | --- |
| All except detected columns (default) | Every column's examples, except columns that look sensitive |
| All | Every column's examples |
| None | No examples, whatever is chosen per column |

You can also include or exclude single columns. An exclusion always applies.

The setting is about these examples only. It doesn't change what the API or MCP
can query, and it doesn't cover query results: an answer's rows are sent to the
model ([data retention](./data-retention.md#what-the-model-provider-receives)).

## Which columns are detected

Detection reads column names and the sampled values, before they are shortened.
It looks for emails, IP addresses, phone and card numbers, JWTs and tokens,
including inside JSON. It suggests whole columns, and it isn't proof that a
column is safe. A column outside the sample is judged by its name alone.

## How much is read

At most 20 tables, 30 columns a table, 10,000 rows a table, three values a
column and 64 KiB a response, with five seconds a query and twenty seconds in
all. Only the first 40 characters of a value are kept, in the draft. A table
whose sample is too large or fails has no examples.

Distinct counts, value lengths and pattern names ("looks like an email") are
sent even when examples aren't.

## When it applies

The policy is read and applied each time a prompt is built, so a change applies
from the next message, and to schemas read earlier. If it can't be read, the
turn fails; it never falls back to a wider setting.

It can't recall what was already sent, and it doesn't rewrite conversations: a
value you typed, or that the model repeated, stays in the chat.
