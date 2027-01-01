---
title: "DNS and the proxy"
description: "The two DNS names a public hypequery instance needs, the bundled Caddy proxy, and how to use your own."
---

<!-- Written from cloud/docs/self-hosting/proxy-and-dns.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

## The two names

| Name | Example | DNS record |
| --- | --- | --- |
| The app's host | `analytics.example.com` | `A` / `AAAA` to the machine |
| The customer domain | `customers.example.net` | A wildcard, `*.customers.example.net`, to the machine |

Each project is served at `{slug}.<customer domain>`, where the slug is
chosen when the project is created. The app's host must not be on or under
the customer domain: `setup.sh` and the web service both refuse it.

A wildcard record is needed because projects are created in the app, long
after DNS is set up. If your DNS provider can't make one, add a record per
project as you create it.

## The bundled proxy

`setup.sh --app-host … --customer-domain …` turns on Caddy
(`COMPOSE_PROFILES=proxy`), which listens on ports 80 and 443 and gets
certificates from Let's Encrypt:

- the app's host, when Caddy starts;
- each project's host, the first time someone visits it. Caddy first asks the
  web service whether a project with that slug exists, so nobody can make
  your instance request certificates for hosts you don't serve.

This needs no DNS provider credentials. Two things to know:

- Ports 80 and 443 must be reachable from the internet for the certificate
  challenge.
- Let's Encrypt limits new certificates to 50 per registered domain per week.
  An instance creating more projects than that in a week needs a wildcard
  certificate, which means your own proxy (below).

The first visit to a new project's host takes a few seconds while its
certificate is issued.

## Your own proxy or load balancer

```bash
./setup.sh --app-host analytics.example.com --customer-domain customers.example.net --own-proxy
```

Caddy is left off, and the app listens on `127.0.0.1:3000`. Your proxy must:

1. terminate TLS for the app's host and for `*.<customer domain>`. A wildcard
   certificate for the customer domain is the simple way;
2. forward both to `127.0.0.1:3000` **with the original `Host` header**: the
   web service decides which project a request is for from it;
3. set `X-Forwarded-For` and `X-Forwarded-Proto`;
4. not buffer responses: chat and MCP stream;
5. not expose `/api/self-hosted/*` on the app's host. It answers Caddy's
   certificate question and is of no use to anyone else.

`HYPEQUERY_TRUSTED_PROXY_HOPS` in `web.env` is how many proxies add their own
entry to `X-Forwarded-For` after the caller's. Behind one proxy, the bundled
one included, the last entry is the caller and the number is 0. With a CDN or
a load balancer in front of that proxy, the proxy adds the CDN's address
after the caller's, and the number is 1. Rate limits take the caller's
address from that many entries back. Too high a number trusts an address the
caller wrote themselves, or finds none and limits every caller as one; too
low sees every caller as the CDN.

Your proxy must put the address it saw as the last entry of
`X-Forwarded-For`. Caddy does, and so does nginx's
`$proxy_add_x_forwarded_for`. A proxy that passes the caller's own header
through unchanged lets the caller choose their address.

For nginx, the part that matters:

```nginx
server {
  listen 443 ssl;
  server_name analytics.example.com *.customers.example.net;

  location /api/self-hosted/ { return 404; }

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 300s;
  }
}
```

## One machine, no DNS

`./setup.sh` with no hosts serves the app at `http://localhost:3000` and
projects at `http://{slug}.projects.localhost:3000`, over http. Browsers
resolve `*.localhost` to the machine themselves. This is for trying
hypequery; it is reachable only from that machine.
