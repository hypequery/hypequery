import { z } from "zod";

import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { uuid as id } from "./utils/shapes";

/**
 * The provider's notes for customers' assistants (decision 0024) as
 * registry operations: the all-customers note and one customer's note, each
 * returned with the block the model receives for that customer.
 *
 * Off the member connector for now: decision 0025 §4.2 puts them
 * there with its own review, since a saved note reaches every end user's
 * next turn.
 */

const store = () => import("@/lib/customer-context/store");

const layer = z.enum(["allCustomers", "customer"]);

const contextOutput = z.object({
  allCustomers: z.string().nullable(),
  /** The customer the preview is for, when one was named. */
  customer: z.object({ tenant: id, note: z.string().nullable() }).nullable(),
  /** Customers with a note of their own, by id. */
  tenantsWithNotes: z.array(id),
  /** Exactly what embedded chat's model receives; empty when there is nothing to send. */
  preview: z.string(),
});

async function readContext(projectId: string, tenant: string | undefined) {
  const [
    { readAllCustomersNote, readTenantNote, listTenantIdsWithNotes },
    { customerContextBlock },
  ] = await Promise.all([store(), import("@/lib/customer-context/prompt")]);
  const [allCustomers, note, tenantsWithNotes] = await Promise.all([
    readAllCustomersNote(projectId),
    tenant ? readTenantNote(projectId, tenant) : null,
    listTenantIdsWithNotes(projectId),
  ]);
  if (note === undefined) {
    throw new OperationError("TENANT_NOT_FOUND", "There is no such customer here.");
  }
  return {
    allCustomers,
    customer: tenant ? { tenant, note } : null,
    tenantsWithNotes,
    preview: customerContextBlock({ allCustomers, customer: note }),
  };
}

export const customerContextGet = defineOperation({
  name: "customerContext.get",
  summary:
    "Read the note for all customers' assistants and, for a chosen customer, its own note and the exact block its model receives.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  surfaces: { connector: false },
  http: { method: "GET", path: "/projects/{project}/customers/context" },
  input: z.object({
    project: z.string(),
    tenant: id.optional().describe("A customer's id from tenants.list, to preview as."),
  }),
  output: contextOutput,
  errors: ["TENANT_NOT_FOUND"],
  handler: async ({ project }, input) => await readContext(project.project.id, input.tenant),
});

export const customerContextSet = defineOperation({
  name: "customerContext.set",
  summary:
    "Replace the all-customers note or one customer's note (plain text, up to 2,048 characters; empty clears it). It reaches the next turn of every affected end user.",
  scope: "project",
  capability: "embed:manage",
  destructive: false,
  surfaces: { connector: false },
  http: { method: "PUT", path: "/projects/{project}/customers/context" },
  input: z.object({
    project: z.string(),
    layer: layer.describe("allCustomers: every customer; customer: the one named by tenant."),
    tenant: id.optional().describe("Required for layer customer; for allCustomers, the preview's."),
    text: z.string().nullable().describe("The note; empty or null clears it."),
  }),
  output: contextOutput.extend({
    /** Kinds of credential replaced in the saved text. */
    redacted: z.array(z.string()),
  }),
  errors: ["TENANT_NOT_FOUND"],
  handler: async ({ project }, input) => {
    if (input.layer === "customer" && !input.tenant) {
      throw new OperationError("INVALID_INPUT", "Name the customer whose note to set.", [
        { path: "tenant", message: "Required for layer customer." },
      ]);
    }
    const [
      { sanitizeContextNote, MAX_CONTEXT_NOTE_CHARACTERS },
      { writeAllCustomersNote, writeTenantNote },
    ] = await Promise.all([import("@/lib/customer-context/note"), store()]);
    const result = sanitizeContextNote(input.text);
    if (!result.ok) {
      throw new OperationError(
        "INVALID_INPUT",
        result.reason === "too_long"
          ? `Keep the note under ${MAX_CONTEXT_NOTE_CHARACTERS.toLocaleString("en-US")} characters.`
          : "The note must be text.",
        [{ path: "text", message: result.reason }],
      );
    }
    if (input.layer === "allCustomers") {
      await writeAllCustomersNote(project.project.id, result.note);
    } else if (!(await writeTenantNote(project.project.id, input.tenant!, result.note))) {
      throw new OperationError("TENANT_NOT_FOUND", "There is no such customer here.");
    }
    return {
      ...(await readContext(project.project.id, input.tenant)),
      redacted: [...result.redacted],
    };
  },
});
