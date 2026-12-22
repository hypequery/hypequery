import { z } from "zod";

import {
  customerAppListingFieldsSchema,
  domainIssueMessage,
  listingConflictIssues,
} from "@/lib/customer-app/listing";
import { defineOperation } from "./define";
import { OperationError } from "./errors";

/**
 * Whether the project's customers can find it in the hypequery app
 * (decision 0019 §13). Reading is open to anyone who sees Customer access;
 * changing it is Admin-only. Listing publishes the company's name to anyone
 * using the app, so an agent needs `confirm` to change it. Unlisting ends
 * discovery and new sign-ins from the app, never grants already issued.
 */

const listing = z.object({
  enabled: z.boolean(),
  displayName: z.string(),
  discoveryDomains: z.array(z.string()),
  revision: z.number().int(),
  updatedAt: z.string().nullable(),
});

function view(
  saved: Awaited<
    ReturnType<typeof import("@/lib/customer-app/listing-store").readCustomerAppListing>
  >,
) {
  return saved
    ? {
        enabled: saved.enabled,
        displayName: saved.displayName,
        discoveryDomains: [...saved.discoveryDomains],
        revision: saved.revision,
        updatedAt: saved.updatedAt.toISOString(),
      }
    : { enabled: false, displayName: "", discoveryDomains: [], revision: 0, updatedAt: null };
}

export const customerAppGet = defineOperation({
  name: "customerApp.get",
  summary:
    "Show whether customers can find this company in the hypequery app, its display name and discovery email domains.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/app-listing" },
  input: z.object({ project: z.string() }),
  output: z.object({ listing }),
  errors: [],
  handler: async ({ project }) => {
    const { readCustomerAppListing } = await import("@/lib/customer-app/listing-store");
    return { listing: view(await readCustomerAppListing(project.project.id)) };
  },
});

export const customerAppSet = defineOperation({
  name: "customerApp.set",
  summary:
    "List or unlist this company in the hypequery app, with the name customers search for and their email domains. Unlisting keeps existing connections.",
  scope: "project",
  capability: "embed:manage",
  destructive: true,
  http: { method: "PUT", path: "/projects/{project}/customers/app-listing" },
  input: customerAppListingFieldsSchema.extend({ project: z.string() }),
  output: z.object({ listing }),
  errors: ["STALE_REVISION", "NOT_CONFIGURED"],
  handler: async ({ project, actor }, input) => {
    const { saveCustomerAppListing } = await import("@/lib/customer-app/listing-store");
    const saved = await saveCustomerAppListing(project.project.id, input, actor.userId);
    switch (saved.status) {
      case "saved":
        return { listing: view(saved.listing) };
      case "stale":
        throw new OperationError(
          "STALE_REVISION",
          "Someone else changed this listing since you read it.",
        );
      case "invalid-domains":
        throw new OperationError(
          "INVALID_INPUT",
          "Some discovery domains can't be used.",
          saved.issues.map((issue) => ({
            path: "discoveryDomains",
            message: domainIssueMessage(issue),
          })),
        );
      case "taken":
        throw new OperationError(
          "INVALID_INPUT",
          "Another company's listing already uses this name or one of these domains.",
          listingConflictIssues(saved),
        );
      case "sign-in-required":
        throw new OperationError(
          "NOT_CONFIGURED",
          "Set up customer sign-in (OIDC) first: listed customers sign in with your login.",
        );
    }
  },
});
