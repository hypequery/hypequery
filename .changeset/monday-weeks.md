---
"@hypequery/datasets": major
"@hypequery/postgres": minor
"@hypequery/cli": patch
---

Start weeks on Monday, as ISO 8601 does. This applies to `by: 'week'`, relative ranges such as `'this week'` and `'last 2 weeks'`, week-to-date windows, week shifts, and weekly funnel and retention cohorts, on ClickHouse and Postgres.

After the upgrade, weekly `period` labels move by up to six days and rows near a week boundary move between weeks. Clear stored or cached weekly results: they do not line up with new ones.

Consumer-breaking: weekly buckets, labels and week-based ranges start on Monday instead of Sunday, with no type change. Migration: for Sunday weeks, declare a dimension with `sql: 'toStartOfWeek(<column>)'` and group by it instead of `by: 'week'`.
