import {
  changeRetention,
  type RetentionChangeInput,
  type RetentionChangeResult,
} from "@/lib/retention/store";

import { customRetentionEnabled } from "./access";

/** Saves periods of the organisation's own choosing, when its plan includes that. */
export async function saveCustomRetention(
  input: RetentionChangeInput,
): Promise<RetentionChangeResult | { readonly status: "not-in-plan" }> {
  if (!(await customRetentionEnabled(input.organizationId))) return { status: "not-in-plan" };
  return changeRetention(input);
}
