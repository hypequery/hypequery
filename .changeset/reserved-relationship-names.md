---
"@hypequery/datasets": patch
---

Quote relationship names used as join aliases. On Postgres, a relationship named `order`, `user` or any other reserved word failed with a syntax error. On ClickHouse the same happened with `all`, `distinct`, `not`, `null`, `true`, `false`, `inf` and `nan`. ClickHouse SQL for every other name is unchanged.
