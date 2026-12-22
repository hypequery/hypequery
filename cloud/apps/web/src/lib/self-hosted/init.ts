import type { ClickHouseConnectionInput } from "@hypequery/onboard-engine/connection-input";

import type { InitConfig } from "./init-config";

/** What init reads and writes. The real one is `init-store.ts`. */
export interface InitStore {
  findUserId(email: string): Promise<string | null>;
  /** An account that signs in with this password, its email already verified. */
  createUser(user: InitConfig["user"]): Promise<string>;
  findOrganizationId(slug: string): Promise<string | null>;
  /** Whether the user is a member who may create its projects and change their connections. */
  managesOrganization(userId: string, organizationId: string): Promise<boolean>;
  /** The user becomes the organisation's owner. */
  createOrganization(input: { name: string; slug: string; userId: string }): Promise<string>;
  /** The organisation's project at `{slug}.<customer domain>`, created when missing. */
  ensureProject(input: {
    organizationId: string;
    slug: string;
    projectName: string;
  }): Promise<InitProject>;
  hasConnection(project: InitProject): Promise<boolean>;
  /** Tests, seals and saves. A message when ClickHouse couldn't be used. */
  saveConnection(
    project: InitProject,
    userId: string,
    connection: ClickHouseConnectionInput,
  ): Promise<{ saved: true } | { saved: false; message: string }>;
}

export type InitProject = { readonly organizationId: string; readonly projectId: string };

export interface InitOptions {
  readonly log: (line: string) => void;
  /** ClickHouse beside the instance may still be starting. */
  readonly connectionAttempts?: number;
  readonly wait?: (milliseconds: number) => Promise<void>;
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Creates whatever of the configured account, organisation, project and
 * connection doesn't exist yet. Safe to run at every start.
 *
 * A ClickHouse that can't be reached is reported and left for the next start
 * (or for the app's own connection page): it never stops the instance.
 */
export async function initializeInstance(
  config: InitConfig,
  store: InitStore,
  options: InitOptions,
): Promise<void> {
  let userId = await store.findUserId(config.user.email);
  if (!userId) {
    userId = await store.createUser(config.user);
    options.log(`Init: created the account ${config.user.email}.`);
  }
  if (!config.workspace) return;

  let organizationId = await store.findOrganizationId(config.workspace.slug);
  if (!organizationId) {
    organizationId = await store.createOrganization({
      name: config.workspace.organizationName,
      slug: config.workspace.slug,
      userId,
    });
    options.log(`Init: created the organisation ${config.workspace.slug}.`);
  } else if (!(await store.managesOrganization(userId, organizationId))) {
    // Anyone who can sign up may have taken the name. Saving the connection here
    // would let that organisation's members query the operator's ClickHouse.
    options.log(
      `Init: the organisation ${config.workspace.slug} exists and ${config.user.email} can't manage it, so its project and connection were left alone. Set HYPEQUERY_INIT_ORG_SLUG to another name, or make that account an admin.`,
    );
    return;
  }
  const project = await store.ensureProject({
    organizationId,
    slug: config.workspace.slug,
    projectName: config.workspace.projectName,
  });
  if (!config.clickhouse || (await store.hasConnection(project))) return;

  const attempts = options.connectionAttempts ?? 10;
  let message = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const outcome = await store.saveConnection(project, userId, config.clickhouse);
    if (outcome.saved) {
      options.log("Init: connected the project to ClickHouse.");
      return;
    }
    message = outcome.message;
    if (attempt < attempts) await (options.wait ?? wait)(3_000);
  }
  options.log(
    `Init: could not connect the project to ClickHouse (${message}). It will be tried again at the next start; the app's connection page works too.`,
  );
}
