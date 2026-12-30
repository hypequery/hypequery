---
"@hypequery/mcp": patch
---

An MCP server started with `--client-contract-url` accepts hour and minute periods with a UTC offset (`2026-10-25T02:00:00+02:00`), which `@hypequery/datasets` 1.0 servers will send. Before, it refused the whole result. Update it before the server it reads from.
