---
"@hypequery/datasets": patch
---

Fix hourly window, cumulative and shift measures on ClickHouse 26.12 across a fractional UTC offset change, such as the 30-minute DST jump in `Australia/Lord_Howe`. ClickHouse 26.12 (ClickHouse#131620) starts the hours after such a change on the wall clock (`03:00`, `04:00`), where earlier servers used a `:30` grid for the rest of that day. The time-measure compiler stepped hour buckets by adding 3600 seconds, so on 26.12 the output series stayed on `:30` and rows after the change missed their bucket. Hour buckets are now stepped with `toStartOfHour(addHours(...))`, so the series follows whichever hour grid the server uses. Results in whole-hour zones and on earlier servers are unchanged.
