/**
 * Tells a self-hosted instance's admins that a newer release exists. Once a day
 * the scheduler reads this repository's public release tags from GitHub and
 * keeps the newest one worth moving to; the app shows it in the account menu.
 *
 * The request carries nothing about the instance. `UPDATE_CHECK_ENABLED=false`
 * turns it off.
 */

import { isHostedCloud } from "@/lib/entitlements/instance";

import { newestUpdate } from "./release-version";
import { instanceVersion } from "./telemetry";

type Environment = Readonly<Record<string, string | undefined>>;

export const UPDATE_CHECK_ENABLED = "UPDATE_CHECK_ENABLED";
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;
export const UPDATE_CHECK_TIMEOUT_MS = 10_000;

const TAG_PREFIX = "app-v";
/** Every tag of the app, and none of the npm packages' in the same repository. */
export const RELEASE_TAGS_URL = `https://api.github.com/repos/hypequery/hypequery/git/matching-refs/tags/${TAG_PREFIX}`;
const RELEASE_NOTES_URL = `https://github.com/hypequery/hypequery/releases/tag/${TAG_PREFIX}`;

export function updateCheckSettingProblems(environment: Environment): string[] {
  const enabled = environment[UPDATE_CHECK_ENABLED]?.trim();
  return enabled && enabled !== "true" && enabled !== "false"
    ? [`${UPDATE_CHECK_ENABLED} must be "true" or "false".`]
    : [];
}

/** Off in our hosted deployment, outside production, and when the operator says so. */
export function updateCheckEnabled(environment: Environment): boolean {
  return (
    !isHostedCloud(environment) &&
    environment.NODE_ENV === "production" &&
    environment[UPDATE_CHECK_ENABLED]?.trim() !== "false"
  );
}

/** What start-up prints. */
export function updateCheckNotice(environment: Environment): string {
  return updateCheckEnabled(environment)
    ? `Update check is on: release tags are read from ${new URL(RELEASE_TAGS_URL).origin} once a day. ${UPDATE_CHECK_ENABLED}=false turns it off.`
    : "Update check is off.";
}

export interface UpdateStore {
  read(): Promise<string | null>;
  write(version: string): Promise<void>;
}

/** The app versions tagged, which may be none; null when the answer isn't a list of tags. */
function releaseVersions(answer: unknown): string[] | null {
  if (!Array.isArray(answer)) return null;
  const refs = answer.map((entry: { ref?: unknown } | null) => entry?.ref);
  if (!refs.every((ref) => typeof ref === "string")) return null;
  const prefix = `refs/tags/${TAG_PREFIX}`;
  return refs.filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length));
}

/**
 * Reads the release tags and keeps the newest update. An instance with no route
 * to GitHub is normal, so a check that fails is dropped quietly and the last
 * answer stays.
 */
export async function checkForUpdate(
  environment: Environment,
  dependencies: { readonly store: UpdateStore; readonly fetch: typeof fetch },
): Promise<void> {
  if (!updateCheckEnabled(environment)) return;
  let refs: unknown;
  try {
    const response = await dependencies.fetch(RELEASE_TAGS_URL, {
      // GitHub refuses a request with no user agent. This one names no version.
      headers: { accept: "application/vnd.github+json", "user-agent": "hypequery-app" },
      redirect: "error",
      signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return;
    refs = await response.json();
  } catch {
    return;
  }
  const releases = releaseVersions(refs);
  if (!releases) return;
  // Its own version when nothing is newer, so a withdrawn release stops being offered.
  const version = instanceVersion(environment);
  await dependencies.store.write(newestUpdate(version, releases) ?? version);
}

export interface AvailableUpdate {
  readonly version: string;
  readonly notesUrl: string;
}

/**
 * The update to show, or null. Compared again here: the instance may have been
 * upgraded since the last check.
 */
export async function availableUpdate(
  environment: Environment,
  store: Pick<UpdateStore, "read">,
): Promise<AvailableUpdate | null> {
  if (!updateCheckEnabled(environment)) return null;
  const found = await store.read();
  const version = found && newestUpdate(instanceVersion(environment), [found]);
  return version ? { version, notesUrl: `${RELEASE_NOTES_URL}${version}` } : null;
}
