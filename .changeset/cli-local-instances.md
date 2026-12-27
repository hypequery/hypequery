---
"@hypequery/cli": patch
---

`hypequery mcp --self-test --url` and `generate:client --cloud` work with a hypequery running on your own machine, whose projects are served at `http://<project>.projects.localhost:<port>`. Both used to refuse the address because it isn't https, and Node could not resolve it on macOS.
