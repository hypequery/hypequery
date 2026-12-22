import { AuthNotice } from "@/components/auth/auth-notice";
import { isConnectorConsent } from "@/lib/connector/consent";
import { oauthQueryFrom, type SearchParams } from "../oauth-query";
import { CustomerConnectClient } from "./customer-connect-client";

export const dynamic = "force-dynamic";

/** A customer finds their company, then signs in with its login. */
export default async function CustomerConnectPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const oauthQuery = oauthQueryFrom(await searchParams);
  if (!isConnectorConsent(oauthQuery)) {
    return (
      <AuthNotice
        title="Invalid connection request"
        description="Return to your AI assistant and connect to hypequery again."
      />
    );
  }
  return <CustomerConnectClient oauthQuery={oauthQuery} />;
}
