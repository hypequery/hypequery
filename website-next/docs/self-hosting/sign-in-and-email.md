---
title: "Sign-in and email"
description: "Set up single sign-on, choose who may create an account, and send email from a self-hosted hypequery instance."
---

<!-- Written from cloud/docs/self-hosting/sign-in-and-email.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

All of these are settings in `web.env`
([reference](/docs/self-hosting/configuration#sign-in-and-email)).

## The default

Email and password, with no email sent. The first account created on an
empty instance becomes the owner of the organisation it creates.

Without mail:

- an email address is not verified, so anyone who can reach the sign-in page
  can create an account with any address. On a public instance, set
  `AUTH_DISABLE_SIGNUP=true` once the first account exists;
- an invitation is a link you copy from Settings and send yourself;
- a forgotten password can't be reset from the sign-in page. Configuring mail
  turns that on.

## Who may create an account

| Setting | Effect |
| --- | --- |
| none | Anyone who reaches the sign-in page |
| `AUTH_DISABLE_SIGNUP=true` | Only someone with a pending invitation. The first account on an empty instance is always let in |
| `HYPEQUERY_DEFAULT_ORG_ID` | New accounts join that organisation instead of creating their own. Its id: `docker compose exec postgres psql -U hypequery -c "select id, name from organization"` |
| `AUTH_DOMAINS_WITH_SSO_ENFORCEMENT=example.com` | Addresses at that domain must use a provider, not a password |

## Who may create an organisation

Anyone signed in, by default. With an [enterprise licence](/docs/self-hosting/licence) you
can limit it:

```bash
HYPEQUERY_ALLOWED_ORG_CREATORS=ada@example.com,bob@example.com
# or nobody
HYPEQUERY_ALLOWED_ORG_CREATORS=none
```

- Capital letters don't matter. Domains and wildcards aren't accepted.
- The address must be verified, or anyone could sign up with a listed one.
  Mail verifies it, and so does a provider that reports the address as
  verified. Without mail, an account created with a password is never
  verified.
- Someone who can't create an organisation, and isn't in one, sees a page
  saying who to ask. Invited people and members of the default organisation
  aren't affected.
- Organisations that already exist stay as they are.

[Headless init](/docs/self-hosting/configuration#headless-init) isn't limited, because it
acts for you. On a new instance set to `none`, or one without mail, use it to
create the first organisation: set `HYPEQUERY_INIT_USER_EMAIL`,
`HYPEQUERY_INIT_USER_PASSWORD` and `HYPEQUERY_INIT_ORG_NAME`. An account that
already exists keeps its password and becomes the owner.

## Email

Set one of these, and `EMAIL_FROM`:

```bash
SMTP_CONNECTION_URL=smtp://user:password@mail.example.com:587
# or
AUTH_RESEND_KEY=re_…
EMAIL_FROM=hypequery <login@example.com>
```

With mail, a new account verifies its address before it can sign in,
invitations are emailed and can be accepted only by the address they were
sent to, passwords can be reset, and sign-in by emailed link is offered.

## Single sign-on

Every provider is free. Each appears on the sign-in page once its settings
are present. Register this callback with the provider:

```
https://<the app's host>/api/auth/callback/<google|github|gitlab|microsoft|oidc>
```

A generic OpenID Connect provider (Okta, Keycloak, Authentik, Auth0):

```bash
AUTH_OIDC_ISSUER=https://id.example.com/realms/main
AUTH_OIDC_CLIENT_ID=…
AUTH_OIDC_CLIENT_SECRET=…
AUTH_OIDC_NAME=Keycloak
```

The issuer must serve `/.well-known/openid-configuration`, and the app
uses PKCE (S256). To leave only single sign-on, add
`AUTH_DISABLE_USERNAME_PASSWORD=true`.

The app reads the issuer's configuration once, when it starts. If the
provider can't be reached then, the log says `Provider "oidc": discovery left
no usable authorization endpoint`, and signing in with it fails until the web
service restarts: `docker compose restart web` once the provider is back.

A provider sign-in is never merged into an existing account because the
email matches: someone who already has a password account links the provider
while signed in.

## Your customers' sign-in

How your customers' users sign in to an embed or an MCP connector is separate
from all of this: it is configured per project in Settings, under Customer
access, with your own identity provider.
