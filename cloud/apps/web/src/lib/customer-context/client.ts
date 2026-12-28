import { requestJson, withJson } from "@/lib/client/fetch";

const tenantPath = (tenantId: string) =>
  `/api/embed/tenants/${encodeURIComponent(tenantId)}/context`;

/** The Context page's calls: the notes. */
export const customerContextApi = {
  /** The all-customers note and which customers have a note of their own. */
  overview: () =>
    requestJson<{ note: string | null; tenantsWithNotes: string[] }>("/api/embed/context"),
  saveAllCustomers: async (note: string) =>
    (await requestJson<{ note: string | null }>("/api/embed/context", withJson("PUT", { note })))
      .note,
  customerNote: async (tenantId: string) =>
    (await requestJson<{ note: string | null }>(tenantPath(tenantId))).note,
  saveCustomer: async (tenantId: string, note: string) =>
    (await requestJson<{ note: string | null }>(tenantPath(tenantId), withJson("PUT", { note })))
      .note,
};
