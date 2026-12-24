import { requestJson, withJson } from "@/lib/client/fetch";
import type { PermissionSetPayload, StoredPermissionSet } from "./permission-set-form";

const PATH = "/api/embed/permission-sets";
const setPath = (id: string) => `${PATH}/${encodeURIComponent(id)}`;

/** Settings › Customer access › Permission sets' reads and writes. */
export const permissionSetsApi = {
  list: async () =>
    (await requestJson<{ permissionSets: StoredPermissionSet[] }>(PATH)).permissionSets,
  create: async (name: string, body: PermissionSetPayload) =>
    (
      await requestJson<{ permissionSet: StoredPermissionSet }>(
        PATH,
        withJson("POST", { ...body, name }),
      )
    ).permissionSet,
  /** Fails with status 409 when the set changed since `stored` was read. */
  update: async (stored: StoredPermissionSet, body: PermissionSetPayload) =>
    (
      await requestJson<{ permissionSet: StoredPermissionSet }>(
        setPath(stored.id),
        withJson("PUT", { ...body, expectedRevision: stored.revision }),
      )
    ).permissionSet,
  remove: (id: string) => requestJson<unknown>(setPath(id), { method: "DELETE" }),
};
