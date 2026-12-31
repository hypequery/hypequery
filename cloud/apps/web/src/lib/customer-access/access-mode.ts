/**
 * How a member's app tells hypequery which customer a request is for:
 * Customer access step 2. Stored on `embed_settings.access_mode`.
 */
export const CUSTOMER_ACCESS_MODES = ["jwt", "minted", "backend"] as const;

export type CustomerAccessMode = (typeof CUSTOMER_ACCESS_MODES)[number];

/**
 * What the API accepts and a project may have stored. Setup used to offer
 * `internal` as a skip. It never restricted anything, so it's still accepted
 * but reads as no mode chosen (`chosenAccessMode`).
 */
export const ACCEPTED_ACCESS_MODES = [...CUSTOMER_ACCESS_MODES, "internal"] as const;

export type AcceptedAccessMode = (typeof ACCEPTED_ACCESS_MODES)[number];

/** The mode a stored value stands for; null when none is chosen. */
export function chosenAccessMode(stored: AcceptedAccessMode | null): CustomerAccessMode | null {
  return stored === "internal" ? null : stored;
}

/** The order Setup offers them: the recommended one first. */
export const CUSTOMER_ACCESS_MODE_ORDER = [
  "minted",
  "jwt",
  "backend",
] as const satisfies readonly CustomerAccessMode[];

/** The one to pick when unsure: it works with any sign-in, for the embed and browser queries. */
export const RECOMMENDED_ACCESS_MODE: CustomerAccessMode = "minted";

export const CUSTOMER_ACCESS_MODE_LABELS: Readonly<
  Record<CustomerAccessMode, { readonly title: string; readonly description: string }>
> = {
  minted: {
    title: "Tokens from your server",
    description:
      "Your server issues short-lived tokens. Works with any sign-in, and with the embed.",
  },
  jwt: {
    title: "Your sign-in provider's tokens",
    description: "Use your Clerk, Auth0 or Supabase token if it carries the customer ID.",
  },
  backend: {
    title: "Only your server calls hypequery",
    description: "Your server queries for your app. Not for the embed.",
  },
};

/** The docs page Setup's sections link to; each section has an anchor on it. */
export const CUSTOMER_ACCESS_DOCS = "https://hypequery.com/docs/cloud/customer-access";

/** How to scope a dataset to each customer in code. */
export const TENANT_KEY_DOCS =
  "https://hypequery.com/docs/datasets/multi-tenancy#declare-the-tenant-key";

/** Modes whose prove-it runs under a server key the step created. */
export const KEY_ACCESS_MODE_LIST = [
  "minted",
  "backend",
] as const satisfies readonly CustomerAccessMode[];

export const KEY_ACCESS_MODES: ReadonlySet<AcceptedAccessMode> = new Set(KEY_ACCESS_MODE_LIST);

/**
 * Whether Customer access is done: which data is per customer is settled
 * (step 1) and a way of identifying users is chosen (step 2). A project with
 * no customers never needs it done.
 */
export function customerAccessDone(input: {
  readonly mode: CustomerAccessMode | null;
  readonly scopeSettled: boolean;
}): boolean {
  return input.mode !== null && input.scopeSettled;
}
