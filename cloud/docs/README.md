# Docs

Running an instance: [self-hosting](./self-hosting/README.md). The rest explain
how the app works, for people operating it closely or changing it.

## How it works

- [app-architecture.md](./app-architecture.md): what runs where, the API
  surface, gateway limits, and where code lives
- [decisions.md](./decisions.md): the design decisions that code comments cite
- [tenant-authority.md](./tenant-authority.md): how a request's customer is
  decided
- [tenant-failure-modes.md](./tenant-failure-modes.md): what a refused caller
  sees, and what you see
- [embed-origins.md](./embed-origins.md): which sites may embed a project
- [charts.md](./charts.md), [tables.md](./tables.md): how results are drawn

## Security, limits and data

- [threat-model.md](./threat-model.md): what is protected, and what isn't
- [abuse-and-dos-protections.md](./abuse-and-dos-protections.md): every limit, in
  order
- [data-retention.md](./data-retention.md): what is stored, for how long, and
  what leaves the machine
- [request-log-retention.md](./request-log-retention.md),
  [usage-metering.md](./usage-metering.md)
- [assistant-sample-policy.md](./assistant-sample-policy.md),
  [onboarding-query-history.md](./onboarding-query-history.md): what the
  assistant may read
- [browser security policy](../apps/web/SECURITY.md)
- [observability-slos.md](./observability-slos.md): traces and metrics over OTLP

## Developing

- [csv-uploads-local-dev.md](./csv-uploads-local-dev.md)

To report a vulnerability, see the
[security policy](../../.github/SECURITY.md).
