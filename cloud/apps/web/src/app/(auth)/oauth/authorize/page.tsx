import Link from "next/link";
import { AuthNotice } from "@/components/auth/auth-notice";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import { readMcpOAuthClient } from "@/lib/mcp-oauth/clients";
import { canApproveMcpConnection } from "@/lib/mcp-oauth/consent-policy";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { redirectLabel } from "@/lib/mcp-oauth/redirect-label";
import { resolveMcpResource } from "@/lib/mcp-oauth/resource";
import { connectorConsentFor, isConnectorConsent } from "@/lib/connector/consent";
import { McpAuthorizeClient } from "./authorize-client";
import { ConnectorAuthorizeClient } from "./connector-authorize-client";

type SearchParams = Record<string, string | string[] | undefined>;

function Notice({ title, body }: { title: string; body: string }) {
  return <AuthNotice title={title} description={body} />;
}

/** Better Auth redirects here with a signed, short-lived OAuth query. */
export default async function McpAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, values] of Object.entries(params)) {
    if (typeof values === "string") query.append(key, values);
    else if (Array.isArray(values)) for (const value of values) query.append(key, value);
  }
  const oauthQuery = query.toString();
  if (isConnectorConsent(oauthQuery)) return <ConnectorConsent oauthQuery={oauthQuery} />;
  const clientId = query.get("client_id");
  const resource = query.get("resource");
  const issuer = oauthIssuer();
  const parsed = resource && issuer ? await resolveMcpResource(resource, issuer) : null;
  if (!clientId || !parsed || query.get("response_type") !== "code" || !query.has("sig")) {
    return (
      <Notice
        title="Invalid authorization request"
        body="Return to your MCP client and connect again."
      />
    );
  }

  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user) {
    // The signed query on /login resumes the authorization after sign-in
    // (lib/mcp-oauth/login-resume); a callbackUrl carrying it would be refused.
    redirect(`/login?${oauthQuery}`);
  }

  const client = await readMcpOAuthClient(clientId);
  if (!client) {
    return (
      <Notice title="Unknown MCP client" body="Return to your MCP client and connect again." />
    );
  }
  const access = await resolveDeploymentTargetAccess(
    { kind: "session", userId: session.user.id },
    parsed.target,
  );
  if (!access) {
    return (
      <Notice title="MCP endpoint not found" body="This endpoint is unavailable to your account." />
    );
  }
  if (!canApproveMcpConnection(access.role)) {
    return (
      <Notice
        title="Only admins can connect MCP clients"
        body="Approving a client gives it the roles, customers and datasets you choose, so only organisation owners and admins can approve one. Ask one for an API key with MCP access, and add it to this client's configuration instead."
      />
    );
  }

  return (
    <McpAuthorizeClient
      email={session.user.email}
      clientName={client.name ?? "MCP client"}
      redirectHost={redirectLabel(query.get("redirect_uri") ?? "")}
      project={parsed.target.project}
      oauthQuery={oauthQuery}
    />
  );
}

/** The member connector (`/mcp`): any member approves, capped at their own role. */
async function ConnectorConsent({ oauthQuery }: { oauthQuery: string }) {
  const query = new URLSearchParams(oauthQuery);
  if (!query.has("sig")) {
    return (
      <Notice title="Invalid authorization request" body="Return to Claude and connect again." />
    );
  }
  const requestHeaders = await headers();
  const context = await connectorConsentFor(requestHeaders, oauthQuery);
  if ("error" in context) {
    if (context.status === 401) {
      // The signed query on /login resumes the authorization after sign-in
      // (lib/mcp-oauth/login-resume); a callbackUrl carrying it would be refused.
      redirect(`/login?${oauthQuery}`);
    }
    return <Notice title="Can't connect this client" body={context.error} />;
  }
  const client = await readMcpOAuthClient(context.clientId);
  if (!client) {
    return <Notice title="Unknown client" body="Return to Claude and connect again." />;
  }
  const session = await auth.api.getSession({ headers: requestHeaders });
  return (
    <ConnectorAuthorizeClient
      email={session?.user.email ?? ""}
      clientName={client.name ?? "MCP client"}
      redirectHost={redirectLabel(query.get("redirect_uri") ?? "")}
      organizationName={context.organizationName}
      scopes={context.scopes}
      oauthQuery={oauthQuery}
      footer={
        <p className="mx-auto mt-4 max-w-[440px] text-center text-base text-muted-foreground">
          Customer of a company that uses hypequery?{" "}
          <Link
            href={`/oauth/connect/customer?${oauthQuery}`}
            className="text-foreground underline underline-offset-4"
          >
            Find your company
          </Link>
        </p>
      }
    />
  );
}
