---
"@hypequery/mcp": minor
---

`createMCPHttpHandler` is now stateless and serves MCP 2026-07-28, while still serving 2025-era clients.

- 2026-07-28 clients send self-contained requests (`server/discover`, per-request `_meta`, `Mcp-Method`/`Mcp-Name` headers). 2025-era clients keep working: `initialize` is answered without an `Mcp-Session-Id`, and their later requests stand alone too. `GET` and `DELETE` are answered `405`, because there is no standing stream and no session.
- Nothing is held in memory between requests, so you can run any number of processes behind any load balancer. Sticky routing is no longer needed.
- Every request is authenticated, and every request that lists or calls tools or prompts gets an executor from `createExecutor` for its principal. `initialize`, `server/discover` and notifications never reach the backend. `createExecutor` therefore runs per request: keep it cheap, or cache inside it.
- New options: `maxConcurrentRequests` (default 100, `503` beyond it) and `catalogTtlMs` (the `ttlMs` on 2026-07-28 `tools/list`/`prompts/list` results, default 0; `cacheScope` is always `private`).
- Deprecated: `maxSessions`, `sessionIdleTimeoutMs` and `MCPHttpHandler.sessionCount`. The options are still validated and are otherwise ignored; `sessionCount` is always 0.
- `HypequeryMCPHttpExecutor` no longer latches after the backend's contract changes. It adopts the new contract in place, and the next `tools/list` shows it. A backend `409` during a query is still `MCP_STALE_CONTRACT`, now retryable, with the message "list tools again" instead of "reconnect".
- Browser CORS now allows the `mcp-method` and `mcp-name` request headers, and no longer lists the session headers or `GET`/`DELETE`.

The 2026-07-28 serving comes from `@modelcontextprotocol/server` v2, used only inside the HTTP handler. `MCPToolExecutor`, `HypequeryMCPProtocolServer` and stdio still use `@modelcontextprotocol/sdk` v1 types, so code that compiles against them is unaffected.
