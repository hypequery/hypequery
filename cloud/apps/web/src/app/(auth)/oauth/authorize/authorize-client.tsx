"use client";

import { PageHeading } from "@/components/app/page-heading";
import { useState } from "react";
import { RiPlugLine as PlugZap } from "@remixicon/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  parsePermissionList,
  validatePermissionList,
} from "@/lib/gateway-credentials/permission-list";
import { TenantPicker, type TenantChoice } from "./tenant-picker";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ConsentFinished, useConsentDecision } from "./consent-decision";

export function McpAuthorizeClient({
  email,
  clientName,
  redirectHost,
  project,
  oauthQuery,
}: {
  email: string;
  clientName: string;
  redirectHost: string;
  project: string;
  oauthQuery: string;
}) {
  const [roles, setRoles] = useState("");
  const [scopes, setScopes] = useState("");
  const [tenants, setTenants] = useState<TenantChoice>({ kind: "customers", tenants: [] });
  const { authorizing, error, setError, handoff, decide } =
    useConsentDecision("/api/oauth/authorize");

  function submit(accept: boolean) {
    const tenantList =
      tenants.kind === "customers" ? tenants.tenants.map((tenant) => tenant.tenantKey) : [];
    const invalid = [validatePermissionList(roles), validatePermissionList(scopes)].find(
      (result) => result !== true,
    );
    if (accept && invalid) return setError(invalid);
    if (accept && tenants.kind === "customers" && tenantList.length === 0) {
      return setError("Choose at least one customer, or Internal data only.");
    }

    return decide({
      oauthQuery,
      accept,
      roles: parsePermissionList(roles),
      scopes: parsePermissionList(scopes),
      tenants: tenantList,
    });
  }

  if (handoff) return <ConsentFinished clientName={clientName} handoff={handoff} />;

  return (
    <div className="mx-auto w-full max-w-[440px] bg-bg/90 p-7">
      <PlugZap className="size-5 text-accent" />
      <div className="mt-5">
        <PageHeading title={`Connect ${clientName}`} />
      </div>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        This MCP client is asking to query datasets on the endpoint below. It gets exactly the
        roles, scopes and customers you choose, like an API key, and you can revoke it from the API
        keys page.
      </p>
      <dl className="mt-6 border-y border-border py-4 text-base">
        {[
          ["Signed in as", email],
          ["Endpoint", project],
          ["Returns to", redirectHost],
          ["Access", "1-hour tokens, renewable while this connection is active"],
        ].map(([label, detail]) => (
          <div key={label} className="mt-3 flex items-center justify-between gap-4 first:mt-0">
            <dt className="text-text-dim">{label}</dt>
            <dd className="truncate text-right font-mono text-foreground">{detail}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 space-y-4 text-base">
        <label className="block">
          <span className="text-foreground">Roles</span>
          <Input
            value={roles}
            onChange={(event) => setRoles(event.target.value)}
            placeholder="e.g. analyst"
            disabled={authorizing}
            className="mt-1.5 font-mono"
          />
          <span className="mt-1 block text-text-dim">
            Comma-separated roles your dataset endpoints require.
          </span>
        </label>
        <label className="block">
          <span className="text-foreground">Endpoint scopes</span>
          <Input
            value={scopes}
            onChange={(event) => setScopes(event.target.value)}
            placeholder="e.g. orders:read"
            disabled={authorizing}
            className="mt-1.5 font-mono"
          />
          <span className="mt-1 block text-text-dim">
            Comma-separated. <span className="font-mono">mcp:invoke</span> is always included.
          </span>
        </label>
        <TenantPicker
          oauthQuery={oauthQuery}
          value={tenants}
          onChange={setTenants}
          disabled={authorizing}
        />
      </div>

      {error ? <ErrorNotice message={error} className="mt-5" /> : null}

      <div className="mt-6 grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={authorizing}
          onClick={() => submit(false)}
          className="h-9 rounded-md"
        >
          Deny
        </Button>
        <Button
          type="button"
          onClick={() => submit(true)}
          loading={authorizing}
          loadingText="Connecting…"
          className="h-9 rounded-md "
        >
          Approve
        </Button>
      </div>
    </div>
  );
}
