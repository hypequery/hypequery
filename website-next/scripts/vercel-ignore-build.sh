#!/usr/bin/env bash
# Vercel's Ignored Build Step for the website (`ignoreCommand` in vercel.json).
# Exit 0 skips the build, exit 1 runs it.
#
# Skips a preview when website-next/ is the same as on main, or the same as in the
# branch's last deployment. A branch that reverts a deployed website change builds
# once more, so its preview does not keep the old edit. Production always builds, because the site also reads
# package versions and changelogs from outside website-next/. If anything here
# fails, the build runs.
set -uo pipefail

REPO_URL="${IGNORE_BUILD_REPO_URL:-https://github.com/hypequery/hypequery.git}"

build() { echo "Building: $1"; exit 1; }
skip() { echo "Skipping: $1"; exit 0; }

cd "$(dirname "${BASH_SOURCE[0]}")/.." || build "website-next/ not found"

[ "${VERCEL_ENV:-}" = "preview" ] || build "not a preview deployment"

head="$(git rev-parse HEAD)" || build "no Git checkout"

previous="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -n "$previous" ]; then
  git cat-file -e "$previous^{commit}" 2>/dev/null ||
    git fetch --quiet --depth=1 "$REPO_URL" "$previous" 2>/dev/null
  if git diff --quiet "$previous" "$head" -- . 2>/dev/null; then
    skip "website-next/ is unchanged since the last deployment of this branch"
  fi
fi

# Vercel clones ten commits deep, so the merge base with main is often missing.
# Fetch the commit as well as main: a long branch has its own shallow boundary.
depth=()
[ "$(git rev-parse --is-shallow-repository)" = "true" ] && depth=(--unshallow)
git fetch --quiet --no-tags ${depth[@]+"${depth[@]}"} "$REPO_URL" \
  "+refs/heads/main:refs/ignore-build/main" "$head" ${previous:+"$previous"} || build "could not fetch main"

# Succeeds when website-next/ at commit $1 is the same as where it left main.
matches_main() {
  local base
  base="$(git merge-base refs/ignore-build/main "$1")" && git diff --quiet "$base" "$1" -- .
}

matches_main "$head" || build "this branch changes website-next/, or could not be compared with main"
if [ -n "$previous" ] && ! matches_main "$previous"; then
  build "the last deployment of this branch has website changes that are now gone"
fi
skip "this branch does not change website-next/"
