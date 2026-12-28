# hypequery release commands

## npm canaries

PRs build installable snapshots without npm credentials. Download the
`npm-snapshots` artifact (7 days) and use the tarballs together. For example,
after extracting to `snapshots/`, run
`npm install --legacy-peer-deps ./snapshots/*.tgz` in a scratch project. A
`0.0.0-canary-*` version is below the packages' peer ranges, so npm refuses the
install without that flag. The flag also stops npm installing peers: add the
ones you use, such as `react`. The Cloud compatibility job overrides the Core dependencies
in its disposable workspace with those same files and runs typecheck, lint
and tests. The regular Cloud workflow continues to test the pinned versions.

**CI Build and Release** compares the packages on `main` nightly at 00:37 UTC.
To run now, select **Run workflow** on `main` or run
`gh workflow run ci.yml --ref main`. Leave **force** off unless repairing tags
or intentionally refreshing the full set. A push alone cannot publish canaries.

The build hashes the files in ordinary pnpm packs before assigning temporary
versions. File contents, executable bits, stable versions and dependency ranges
count. Archive timestamps and dependency key order do not. New or changed
packages and their transitive runtime dependents get new snapshots. The CLI also
follows the packages `hypequery init` installs, and records their versions in
its manifest as `canaryVersions`. Dependencies
pin the corresponding snapshot versions, including previous verified versions
for unchanged packages. Peer ranges remain intact. Stable changesets stay untouched.

Only the qualified tarballs in `expected.json` go to npm under `canary`.
After registry verification, `verified-canary/state.json` records each package's
hash, version and source SHA. Pin those exact versions for qualification.
A successful empty batch refreshes the artifact without publishing. Losing the
90-day baseline, including the first run, causes a full bootstrap. A partial
publish leaves the previous baseline in place. Start a fresh manual run on
`main` to retry with new version identifiers.

A package's first publish sets npm's `latest` dist-tag even when it is published
with `--tag canary`, so a new package's `latest` points at a canary until its
first stable release. Ship that release before pointing anyone at a bare
`npm install`.

## npm stable versions

Each user-facing change includes its Changeset. After the implementation PRs
merge, the main workflow creates or updates one `chore: release` PR that consumes
the queued files and updates versions, dependency ranges, changelogs and the lock.
Review that PR after the complete stack lands, so one release contains all client
prerequisites. Preserve the changesets until they are represented in that PR.

The repository's supported version command is:

```bash
pnpm release:version
```

Run it only on a release branch when preparing the equivalent PR locally. It
changes tracked files and does not publish. After review and merge, main's
Changesets job publishes eligible packages with `pnpm release:publish`. Merging to main can therefore publish npm;
opening a draft release PR does not.

Before publishing, require green monorepo checks and both installed-client
matrix jobs on the candidate. After publishing, install the exact versions in a
fresh directory and repeat generation, strict React compilation, browser queries
and MCP stdio. Record package versions, registry integrity values, source SHA and
qualification evidence. A green packed-development run alone does not establish
registry availability or provenance.

### MCP Registry

The stable release verifies the versions missing from npm before publishing
together with any versions reported by Changesets. Changesets can return an
empty list after a successful publish. When the verified list includes the
exact workspace version of `@hypequery/mcp`, main's `mcp-registry` job
lists that version in the official MCP Registry as
`io.github.hypequery/hypequery`. It publishes `packages/mcp-server/server.json`,
whose versions the release version step keeps equal to the package's.

- The registry accepts a version only if that npm release declares the matching
  `mcpName`. The job waits for npm and fails if the field is missing.
- To publish by hand, or to retry, run the **MCP Registry** workflow from the
  Actions tab. It skips a version the registry already lists.
- Validate a manifest locally with `mcp-publisher validate
  packages/mcp-server/server.json`.

## The self-hosted app

The app in `cloud/` has its own version, apart from the npm packages. It is
versioned as one product, `hypequery-app`: `cloud/package.json` holds the
version and `cloud/CHANGELOG.md` the changes. Changesets does the versioning,
from `cloud/.changeset/`, whose README says when a change needs one and which
bump to choose.

1. A PR adds its changeset with `cd cloud && pnpm changeset`.
2. After it merges, the **App release** workflow opens or updates one
   `chore: release app <version>` PR.
3. Merging that PR runs the app's checks, publishes the signed `hypequery-web`
   and `hypequery-executor` images to `ghcr.io`, then creates the tag
   `app-v<version>` and its GitHub release. A pre-release gets its own image tag
   only, never `1` or `latest`.

If a step fails, there is no tag. Fix the cause and run **App release** from the
Actions tab, or let the next push that touches `cloud/` retry it. It builds the
commit that made the version, not the newest one.

GitHub does not run CI on the release PR, because a workflow opened it. The
checks run after the merge, before anything is published.

The workflow does nothing until the repository variable
`SELF_HOSTED_IMAGES_ENABLED` is `true`. Changesets collect until then. After the
first images are published, make both packages public in the organisation's
package settings: GitHub creates them private.

The app starts with release candidates, `1.0.0-rc.0` onwards. To release
`1.0.0`, run `cd cloud && pnpm changeset pre exit` in a PR and merge it; the next
release PR is `1.0.0`. To go back to candidates later, run
`pnpm changeset pre enter rc`.

To build both images without publishing them, run **App images** from the Actions
tab.

## Release guardrails

Decision 0030 (`specs/security-protocol/decisions/0030-release-guardrails.md`)
explains why these exist. In short, an expired `NPM_TOKEN` once stopped every
publish for three days and nobody noticed.

### Trusted publishing (npm OIDC)

The `canary-release` and `release` jobs in `.github/workflows/ci.yml` publish
with npm trusted publishing. There is no npm token. Each job has
`id-token: write` and installs npm 11.5.1 or later, which `pnpm publish` uses.
Provenance is attached to every publish.

Each package needs a trusted publisher on npmjs.com. Code can't create it. A
maintainer with publish rights on the `@hypequery` packages and 2FA enabled
sets one up for each of these 12 packages:

`@hypequery/agent`, `@hypequery/cli`, `@hypequery/clickhouse`,
`@hypequery/cloud-client`, `@hypequery/datasets`, `@hypequery/deployment`,
`@hypequery/mcp`, `@hypequery/postgres`, `@hypequery/protocol`,
`@hypequery/protocol-conformance`, `@hypequery/react`, `@hypequery/serve`

**On the website**, for each package:

1. Open `https://www.npmjs.com/package/<package>`, go to **Settings**, then
   find the **Trusted Publisher** section.
2. Under **Select your publisher**, click **GitHub Actions**.
3. Fill in the fields exactly. They are case-sensitive.
   - **Organization or user:** `hypequery`
   - **Repository:** `hypequery`
   - **Workflow filename:** `ci.yml` (the file name only, not the path)
   - **Environment name:** leave empty
   - **Allowed actions:** allow `npm publish`. Leave `npm dist-tag` off,
     because the workflow never runs `npm dist-tag`.
4. Save. npm doesn't check the settings when you save them. A mistake shows up
   at the first publish as `ENEEDAUTH` or `E404`.

**Or from a terminal** (npm 11.15.0 or later, logged in, account 2FA on):

```bash
for p in agent cli clickhouse cloud-client datasets deployment mcp postgres protocol protocol-conformance react serve; do
  npm trust github "@hypequery/$p" --repo hypequery/hypequery --file ci.yml --allow-publish
done
npm trust list @hypequery/datasets   # check one
```

A new trusted publisher expires if it doesn't publish within 2 days.
After configuration, dispatch a forced canary to exercise every publisher.
If one expires, delete it and create it again.

After the first successful OIDC canary:

1. Delete the `NPM_TOKEN` secret under the repository's **Settings → Secrets and
   variables → Actions**. No workflow reads it any more.
2. Revoke that token on npmjs.com under **Access Tokens**.
3. Optional hardening: for each package, choose **Settings → Publishing
   access → Require two-factor authentication and disallow tokens**. Trusted
   publishing keeps working after this.

You can only add a trusted publisher to a package that already exists on npm.
For a **new package**, a maintainer publishes the first version by hand
(`npm publish --access public` from a clean build, with 2FA) and then adds the
trusted publisher. Do this before the first nightly run. The job discovers all public
packages under `packages/`. Each package's `repository.url` must point at
`github.com/hypequery/hypequery`, or provenance is rejected.
`pnpm check:package-metadata` enforces this.

### Publish verification

After publishing, each job runs `scripts/release/verify-npm-publish.mjs` on the
versions it recorded before publishing. Those are:

- for canaries, every snapshot version;
- for stable releases, every version on `main` that npm lacked before the
  publish, plus changesets' `publishedPackages`.

For each version, `npm view <pkg>@<version> version` must resolve, and the
tarball must download and match `dist.integrity`. The script retries for up to
15 minutes to allow for registry and CDN lag, then fails the job.

The stable list also catches a stable version whose earlier publish failed.
changesets/action doesn't retry such a version while other changesets are
queued, so without this check it would stay missing.

### Failure alerts

When a publish job fails on `main`, the `release-failure-alert` job opens a
GitHub issue labelled `release-failure`, or comments on the one already open.
The report lists the versions that don't resolve on npm and links the run. Each
publish job uploads the versions it recorded as an artifact, and the alert job
reads it. Repeated failures with the same missing packages (exact versions
for stable) are grouped while the issue is open. The daily **Release health**
workflow checks the last successful comparison is at most 72 hours old and
each verified version still matches its npm tag. An unchanged package may
retain its version indefinitely. Run the workflow manually to check recovery.

Reports never race each other:

- One alert job reports both publish jobs.
- The alert job and the daily check share the `release-failure-issue`
  concurrency group.
- If two reports still create two issues at once, the run that created the
  newer one closes it with a link and moves its report to the oldest open
  issue.

Triage:

- **`ENEEDAUTH`, or `E404` on `PUT`:** the package has no trusted publisher, or
  its settings don't match `hypequery` / `hypequery` / `ci.yml`. The workflow
  file may also have been renamed.
- **`E422` mentioning provenance or the repository:** the package's
  `repository.url` doesn't match the repository.
- **npm older than 11.5.1:** check the "Install an npm that supports trusted
  publishing" step.
- **Verification timed out but the publish succeeded:** dispatch a fresh canary
  comparison. For stable releases rerun the job, which skips published versions.

Rerunning a failed job runs it on the same commit. For a stable release, rerun
the `release` job from the run that merged `chore: release`, because no
changesets are queued at that commit. Close the issue once publishing is green.

### Public API reports

`@hypequery/protocol`, `@hypequery/datasets` and `@hypequery/deployment` have
committed API Extractor reports in `packages/<pkg>/api-report/`, one per
`exports` entry point. The `build` job runs `pnpm api:check`. If you change
their public types, run `pnpm turbo run build --filter='@hypequery/*'` and then
`pnpm api:report`. Commit the reports with a changeset that declares
`Consumer-breaking:` (see `.claude/CLAUDE.md`). The `release-tooling` job blocks a PR
that changes a report without that declaration.

## Python SDK and CLI

Python uses its own version, Towncrier fragments and PyPI release workflow. npm
Changesets do not version Python. See the
[Python release guide](../python/hypequery/RELEASING.md), including its integrated
beta checklist and npm prerequisites. Python tag pushes publish only after the
exact-commit verification graph passes. Manual rehearsals build artifacts only.
