# Codex repository instructions

Follow the repository layout, commands, API policies, and release guidance in
`.claude/CLAUDE.md`.

## Code organization

- Keep reusable or independently testable pure helpers in focused files under
  the nearest `utils/` directory, or in a focused domain helper module.
- Do not define utility functions as top-level implementation details inside
  adapters, controllers, builders, or other feature files.
- Keep behavior that depends on an owning class's state as class methods.
- Do not accumulate unrelated helpers in a generic `utils.ts` file.

## Public API changes

- `@hypequery/protocol`, `@hypequery/datasets` and `@hypequery/deployment`
  commit API Extractor reports under `packages/<pkg>/api-report/`. After you
  change their public types, build, run `pnpm api:report` and commit the
  report diff.
- The changeset for a package whose report changed must contain a
  `Consumer-breaking:` line. Use `no` for additive-only changes. Otherwise say
  what breaks and give a migration note. See "Public API reports" in
  `.claude/CLAUDE.md`.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
