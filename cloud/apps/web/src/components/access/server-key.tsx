"use client";
import Link from "next/link";
import { useState } from "react";
import {
  KeyAccessFields,
  NO_CLAIMS,
  hasKeyAccessChoices,
  type KeyClaims,
} from "@/components/credentials/key-access-fields";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import { customerAccessApi, type CustomerAccessView } from "@/lib/customer-access/client";
import { SERVER_KEY_ENV } from "@/lib/customer-access/token-snippets";
import { useAsyncAction } from "@/lib/client/use-async-action";

/**
 * The key the app's server calls hypequery with, for any customer. Created
 * here so Test isolation can run as it; its secret shows once.
 */
export function ServerKey({
  mode,
  view,
  canManage,
  onSaved,
}: {
  /** The saved choice of how the app knows who's signed in. */
  mode: CustomerAccessMode | null;
  view: CustomerAccessView;
  canManage: boolean;
  onSaved: (access: CustomerAccessView["access"]) => void;
}) {
  const [claims, setClaims] = useState<KeyClaims>(NO_CLAIMS);
  const [token, setToken] = useState<string | null>(null);
  const creating = useAsyncAction({ fallback: "Could not create the server key." });

  if (mode === "jwt")
    return (
      <p className="text-base text-muted-foreground">
        Not needed: your users&apos; own tokens are used.
      </p>
    );

  const key = view.access.credential;
  const disabled = !canManage || creating.running || mode === null;
  const create = () =>
    creating.run(async () => {
      if (mode === null) return;
      const result = await customerAccessApi.chooseMode(mode, {
        roles: [...claims.roles],
        scopes: [...claims.scopes],
      });
      setToken(result.token ?? null);
      onSaved(result.access);
    });
  return (
    <>
      {key ? (
        <p className="text-base text-muted-foreground">
          <span className="font-medium text-foreground">{key.label}</span>{" "}
          <code className="font-mono">{key.tokenPrefix}…</code>
          {key.active ? "" : " (revoked or expired)"}
        </p>
      ) : null}
      {hasKeyAccessChoices(view.keyPolicy, claims) ? (
        <section aria-label="Key access" className="space-y-2">
          <p className="text-base font-medium text-foreground">What the key can call</p>
          <KeyAccessFields
            idPrefix="server-key"
            policy={view.keyPolicy}
            value={claims}
            onChange={setClaims}
            disabled={disabled}
          />
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant={key?.active ? "outline" : "default"}
          loading={creating.running}
          disabled={disabled}
          onClick={() => void create()}
        >
          {key ? "Create a new server key" : "Create server key"}
        </Button>
        <Link
          href="/settings/keys"
          className="text-base text-muted-foreground underline underline-offset-2"
        >
          Manage keys
        </Link>
        {mode === null ? (
          <span className="text-base text-muted-foreground">
            Save how your app knows who&apos;s signed in first.
          </span>
        ) : null}
      </div>
      {creating.error ? <ErrorNotice message={creating.error} /> : null}
      {token ? (
        <div className="space-y-1">
          <CopyableCodeBlock label={`${SERVER_KEY_ENV} (shown once)`} code={token} wrap />
          <Callout variant="warning">
            Copy it into your server&apos;s secrets now; hypequery can&apos;t show it again. Never
            put it in browser code or a public environment variable.
          </Callout>
        </div>
      ) : null}
    </>
  );
}
