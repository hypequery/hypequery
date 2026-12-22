import { requestJson } from "@/lib/client/fetch";

const send = (method: "PUT" | "POST", body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

const tenantPath = (tenantId: string) =>
  `/api/embed/tenants/${encodeURIComponent(tenantId)}/context`;

/** The Context page's calls: the notes. */
export const customerContextApi = {
  /** The all-customers note and which customers have a note of their own. */
  overview: () =>
    requestJson<{ note: string | null; tenantsWithNotes: string[] }>("/api/embed/context"),
  saveAllCustomers: async (note: string) =>
    (await requestJson<{ note: string | null }>("/api/embed/context", send("PUT", { note }))).note,
  customerNote: async (tenantId: string) =>
    (await requestJson<{ note: string | null }>(tenantPath(tenantId))).note,
  saveCustomer: async (tenantId: string, note: string) =>
    (await requestJson<{ note: string | null }>(tenantPath(tenantId), send("PUT", { note }))).note,
};
