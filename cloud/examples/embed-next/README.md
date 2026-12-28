# Embedded chat example (Next.js)

A runnable example of hypequery's hosted chat and dashboards in your page: a
Next.js app mints an end-user token on its server and mounts the hosted embed
in an iframe with `mountEmbed` from `@hypequery/embed`.

From `cloud/`:

```bash
# Fill in your project's embed URL, origin, server key, tenant and permission set.
cp examples/embed-next/.env.example examples/embed-next/.env.local
pnpm --filter @hypequery/embed build
pnpm --filter @hypequery/example-embed-next dev
```

Then open http://localhost:3100.

Before it answers, in hypequery:

1. Publish a data model.
2. Create a server API key that may serve the tenant (`HYPEQUERY_SERVER_KEY`).
3. Create a permission set and put its name in `DEMO_PERMISSION_SET`.
4. Add `http://localhost:3100` to the project's allowed origins. That list is
   the hosted embed's `frame-ancestors`: without it the browser refuses to
   frame it here.

The tenant (`DEMO_TENANT`) is registered the first time a token names it,
unless the project lists its customers; then add it under Customer access.

How it fits together:

- `app/api/hypequery-token/route.ts` calls `POST /embed/tokens` with the
  server key and returns `{ token, expiresAt }`. In your app, take the end
  user and tenant from your own session: the example has no sign-in, so the
  route refuses requests outside development. It is the only place a token is
  made: to use your identity provider's JWT, or a token your backend signs
  with a managed signing key (`mintAgentToken` from `@hypequery/agent`),
  return that from this route instead and nothing else changes.
- `app/page.tsx` calls `mountEmbed` with the hosted embed's URL
  (`NEXT_PUBLIC_HYPEQUERY_EMBED_URL`) and a `getToken` that calls that route.
  The iframe asks this page for tokens over postMessage; they are never put
  in a URL or a cookie. Nothing else from the package is needed: no
  components and no stylesheet.

## Dev previews

Without a project, http://localhost:3100/preview/iframe mounts the iframe
with `mountEmbed` and drives it with the protocol's commands (`ask`,
`openThread`, `openDashboard`, `setContext`, `setTheme`), logging what comes
back. The framed page is `/preview/frame`, the app's hosted embed app on a
stand-in client with generated rows.

http://localhost:3100/preview renders that app's components directly, for
working on them. They are the app's internal entries
(`@hypequery/embed/internal/*`), not something to build on.
