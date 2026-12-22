/**
 * A slug: lowercase letters and numbers, single hyphens between. Organisation
 * and project slugs and draft names use it. No imports, so client forms can
 * too; no `g` flag, so the one instance carries no `lastIndex` between callers.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
