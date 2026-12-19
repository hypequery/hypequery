---
'@hypequery/datasets': patch
---

Query time zones keep the caller's IANA spelling instead of ICU's legacy link, so `Asia/Kathmandu` is no longer sent to the database as `Asia/Katmandu`, a name some Postgres builds reject.
