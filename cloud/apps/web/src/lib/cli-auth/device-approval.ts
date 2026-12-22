import { findProjectBySlug } from "@/lib/management-tokens/store";
import { capabilityCapFor } from "@/lib/management-tokens/token";
import type { Capability } from "@/lib/organizations/capabilities";
import { findOrganizationProject, type PendingDeviceAuthorization } from "./device-store";

export type DeviceGrant = {
  /** The project the CLI addresses by default, if any. */
  readonly project: { readonly id: string; readonly slug: string } | null;
  /** True when the token may change only `project`. */
  readonly projectLimited: boolean;
  /** The cap the CLI asked for, checked against the role; null is the role itself. */
  readonly capabilities: Capability[] | null;
};

export type DeviceGrantRefusal = { readonly status: 403 | 404; readonly message: string };

/**
 * What approving a pending device sign-in grants this member. The CLI
 * fixed its project limit and cap when it started; the member may only pick
 * the default project when there is no limit. Used by the page to show the
 * grant and by the approval route to make it, so the two can't disagree.
 */
export async function resolveDeviceGrant(input: {
  readonly pending: PendingDeviceAuthorization;
  readonly organizationId: string;
  readonly role: string;
  /** The project picked on the page; ignored when the CLI asked for a limit. */
  readonly projectId?: string | null;
}): Promise<DeviceGrant | DeviceGrantRefusal> {
  let capabilities: Capability[] | null;
  try {
    capabilities = capabilityCapFor(input.role, input.pending.requestedCapabilities);
  } catch (error) {
    return { status: 403, message: (error as Error).message };
  }

  if (input.pending.requestedProject) {
    const project = await findProjectBySlug(input.organizationId, input.pending.requestedProject);
    if (!project) {
      return {
        status: 404,
        message: `The CLI asked for project "${input.pending.requestedProject}", which isn't in this organisation.`,
      };
    }
    return { project, projectLimited: true, capabilities };
  }
  if (input.projectId) {
    const project = await findOrganizationProject(input.organizationId, input.projectId);
    if (!project)
      return { status: 404, message: "That project does not exist in this organisation." };
    return { project, projectLimited: false, capabilities };
  }
  return { project: null, projectLimited: false, capabilities };
}

export function isDeviceGrantRefusal(
  value: DeviceGrant | DeviceGrantRefusal,
): value is DeviceGrantRefusal {
  return "status" in value;
}
