import { z } from "zod";
import { permissionListSchema } from "@/lib/gateway-credentials/permission-schema";

/** Creating a managed signing key: a name, and the access its tokens act with. */
export const signingKeyCreateInputSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    /** Roles and scopes for the credential the app keeps for the key; none by default. */
    roles: permissionListSchema.default([]),
    scopes: permissionListSchema.default([]),
  })
  .strict();

export type SigningKeyCreateInput = z.infer<typeof signingKeyCreateInputSchema>;
