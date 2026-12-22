import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { AuthNotice } from "@/components/auth/auth-notice";
import { authorizeConnectionLink } from "@/lib/clickhouse/connection-link-access";
import { ConnectClient } from "./connect-client";

export const dynamic = "force-dynamic";

/**
 * A one-time link from the hypequery connector: the member enters
 * ClickHouse details here, in the dashboard, so the password never passes
 * through Claude. It saves to the link's project, whichever is active.
 */
export default async function ConnectPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect(`/login?callbackUrl=${encodeURIComponent(`/connect/${token}`)}`);
  const access = await authorizeConnectionLink(token, session.user.id);
  if (access.status === "forbidden")
    return (
      <AuthNotice
        title="You can't connect ClickHouse here"
        description="Only organisation owners and admins can change a project's connection. Ask one to connect it, or to update your role."
      />
    );
  if (access.status === "invalid")
    return (
      <AuthNotice
        title="This link has expired"
        description="Connection links work once, for 15 minutes, for the person who asked for them. Ask Claude for a new one."
      />
    );
  return (
    <ConnectClient
      token={token}
      project={access.target.project.name}
      organization={access.organizationName}
    />
  );
}
