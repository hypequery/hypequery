---
"@hypequery/cli": patch
---

`hypequery init` in a Next.js project now writes relative imports without `.js` (`./client` instead of `./client.js`). Next.js can't resolve `./client.js` to `client.ts`, so importing the generated `queries.ts` or `api.ts` failed the build. Other projects are unchanged. To fix files generated earlier, remove `.js` from their relative imports.
