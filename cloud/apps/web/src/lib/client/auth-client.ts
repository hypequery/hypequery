import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";
import { organizationClient } from "better-auth/client/plugins";

/**
 * Better Auth client (browser). Server components/actions use `auth.api.*`
 * directly from @/auth; this client is for client components only.
 */
export const authClient = createAuthClient({
  plugins: [magicLinkClient(), organizationClient()],
});

export const { signIn, signOut, useSession } = authClient;
