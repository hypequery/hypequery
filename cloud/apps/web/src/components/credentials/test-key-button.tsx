"use client";
import { useState, type ReactNode } from "react";
import { RiKey2Line as KeyRound } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { IssuedCredential } from "./issued-credential";
import { firstRequest, type KeyExample } from "./key-audience";
import { ErrorNotice } from "@/components/ui/error-notice";

const CREATE_FAILED = "Could not create a test key.";

/** How long a test key lives; real keys are made on the Keys page. */
export const TEST_KEY_DAYS = 7;

/**
 * One click to a working request: a short-lived API key that may name any
 * customer per request, shown once with a ready request for one published API.
 */
export function TestKeyButton({
  example,
  roles = [],
  scopes = [],
  tryIt,
  keyLabel = "Test key",
  expiresInDays = TEST_KEY_DAYS,
  buttonText = "Create a test key",
  after,
}: {
  example: KeyExample;
  /** Roles the published API asks for. */
  roles?: readonly string[];
  /** Scopes the API asks for, or others such as `mcp:invoke` for a key an MCP client will use. */
  scopes?: readonly string[];
  /** What to show with the new key; a request to `example` when omitted. */
  tryIt?: (token: string) => { label: string; code: string };
  /** Overrides for a real key made inline (Connect) rather than a short test key. */
  keyLabel?: string;
  expiresInDays?: number;
  buttonText?: string;
  /** More to show once the key exists, such as a check that uses it. */
  after?: (token: string) => ReactNode;
}) {
  const [token, setToken] = useState<string | null>(null);
  const creating = useAsyncAction({ fallback: CREATE_FAILED });
  if (token)
    return (
      <div className="space-y-3">
        <IssuedCredential token={token} secretName="HYPEQUERY_API_KEY" />
        <CopyableCodeBlock
          {...(tryIt?.(token) ?? {
            label: `Try it: ${example.dataset}`,
            code: firstRequest(example, "backend", null).replace("$HYPEQUERY_API_KEY", token),
          })}
        />
        <p className="text-base text-muted-foreground">
          This key expires in {expiresInDays} days.{" "}
          {example.scoped
            ? `${example.dataset} is customer-scoped: replace <customer-id> with one of your customers' IDs.`
            : null}{" "}
          Make keys for production in Settings → Keys.
        </p>
        {after?.(token)}
      </div>
    );
  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        size="sm"
        variant="outline"
        loading={creating.running}
        loadingText="Creating…"
        onClick={() =>
          void creating.run(async () => {
            const { credential } = await requestJson<{ credential: { token: string } }>(
              "/api/gateway-credentials",
              withJson("POST", {
                label: keyLabel,
                roles,
                scopes,
                tenantAuthority: { kind: "trusted-server" },
                expiresInDays,
              }),
              { fallback: CREATE_FAILED },
            );
            setToken(credential.token);
          })
        }
      >
        <KeyRound />
        {buttonText}
      </Button>
      {creating.error ? <ErrorNotice message={creating.error} /> : null}
    </div>
  );
}
