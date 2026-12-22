/**
 * Headless init (decision 0034 §10): what a self-hosted instance creates when
 * it starts, from `HYPEQUERY_INIT_*`, so a scripted install or the demo needs
 * no one to click through the first-run pages.
 *
 * Everything is created once. A later start with the same values changes
 * nothing: an account that exists keeps its password, a project that has a
 * connection keeps it.
 */

import { clickHouseConnectionSchema } from "@hypequery/onboard-engine/connection-input";
import type { ClickHouseConnectionInput } from "@hypequery/onboard-engine/connection-input";

import { slugify, workspaceSlugProblem } from "@/lib/onboarding/workspace-slug";

type Environment = Readonly<Record<string, string | undefined>>;

export const INIT_PREFIX = "HYPEQUERY_INIT_";
/** The same minimum the sign-up form enforces (`auth.ts`). */
export const INIT_PASSWORD_MIN = 10;
const DEFAULT_PROJECT_NAME = "Analytics";

export type InitConfig = {
  readonly user: { readonly email: string; readonly password: string; readonly name: string };
  /** The organisation the user owns, with its first project. */
  readonly workspace: {
    readonly organizationName: string;
    /** The organisation's slug and the project's hostname label. */
    readonly slug: string;
    readonly projectName: string;
  } | null;
  /** The project's ClickHouse connection, sealed like one saved in the app. */
  readonly clickhouse: ClickHouseConnectionInput | null;
};

function read(environment: Environment, name: string): string | undefined {
  return environment[`${INIT_PREFIX}${name}`]?.trim() || undefined;
}

/**
 * Null when no `HYPEQUERY_INIT_*` variable is set. Problems are appended to
 * `errors`, and the result is then not to be used.
 */
export function parseInitConfig(environment: Environment, errors: string[]): InitConfig | null {
  const set = Object.keys(environment).filter(
    (name) => name.startsWith(INIT_PREFIX) && environment[name]?.trim(),
  );
  if (set.length === 0) return null;

  const email = read(environment, "USER_EMAIL");
  // A password is not trimmed: its spaces are the operator's.
  const password = environment[`${INIT_PREFIX}USER_PASSWORD`] ?? "";
  if (!email || !password) {
    errors.push(
      `${INIT_PREFIX}USER_EMAIL and ${INIT_PREFIX}USER_PASSWORD are required when any ${INIT_PREFIX}* variable is set.`,
    );
  } else {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      errors.push(`${INIT_PREFIX}USER_EMAIL must be an email address.`);
    }
    if (password.length < INIT_PASSWORD_MIN) {
      errors.push(`${INIT_PREFIX}USER_PASSWORD must be at least ${INIT_PASSWORD_MIN} characters.`);
    }
  }

  const organizationName = read(environment, "ORG_NAME");
  const givenSlug = read(environment, "ORG_SLUG");
  const projectName = read(environment, "PROJECT_NAME");
  let workspace: InitConfig["workspace"] = null;
  if (organizationName) {
    const slug = givenSlug ?? slugify(organizationName);
    const problem = workspaceSlugProblem(slug);
    if (problem) {
      errors.push(
        `${INIT_PREFIX}ORG_SLUG ("${slug}") can't be a project's hostname: ${problem} Set ${INIT_PREFIX}ORG_SLUG.`,
      );
    }
    workspace = { organizationName, slug, projectName: projectName ?? DEFAULT_PROJECT_NAME };
  } else if (givenSlug || projectName) {
    errors.push(`${INIT_PREFIX}ORG_NAME is required to create an organisation and its project.`);
  }

  const url = read(environment, "CLICKHOUSE_URL");
  const username = read(environment, "CLICKHOUSE_USERNAME");
  const database = read(environment, "CLICKHOUSE_DATABASE");
  const clickhousePassword = environment[`${INIT_PREFIX}CLICKHOUSE_PASSWORD`];
  let clickhouse: InitConfig["clickhouse"] = null;
  if (url || username || database || clickhousePassword) {
    if (!organizationName) {
      errors.push(
        `${INIT_PREFIX}CLICKHOUSE_* needs ${INIT_PREFIX}ORG_NAME: a connection belongs to a project.`,
      );
    }
    const parsed = clickHouseConnectionSchema.safeParse({
      host: url,
      username,
      database,
      password: clickhousePassword ?? "",
    });
    if (parsed.success) clickhouse = parsed.data;
    else {
      errors.push(
        `${INIT_PREFIX}CLICKHOUSE_URL, ${INIT_PREFIX}CLICKHOUSE_USERNAME and ${INIT_PREFIX}CLICKHOUSE_DATABASE are required together (the URL as http(s)://host:port).`,
      );
    }
  }

  return {
    user: {
      email: (email ?? "").toLowerCase(),
      password,
      name: read(environment, "USER_NAME") ?? "Admin",
    },
    workspace,
    clickhouse,
  };
}
