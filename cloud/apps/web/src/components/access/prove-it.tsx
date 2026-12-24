"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import { customerAccessApi } from "@/lib/customer-access/client";
import type { ProveResult } from "@/lib/customer-access/prove";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { ErrorNotice } from "@/components/ui/error-notice";

/** A server call: no Origin header, as a backend sends. */
const SERVER = "server";

/**
 * Step 4: the app's queries one customer-scoped dataset as the customer
 * the member picks, through the customer origin, then shows a call naming no
 * customer refused. Every failure is a named cause.
 */
export function ProveIt({
  mode,
  origins,
  canManage,
}: {
  mode: CustomerAccessMode;
  origins: readonly string[];
  canManage: boolean;
}) {
  // Null until the member types: until then the first registered customer, so the test can run as is.
  const [typedTenant, setTenantId] = useState<string | null>(null);
  const [tenants, setTenants] = useState<readonly string[]>([]);
  const [from, setFrom] = useState<string>(mode === "backend" ? SERVER : (origins[0] ?? SERVER));
  const [sampleToken, setSampleToken] = useState("");
  const [result, setResult] = useState<ProveResult | null>(null);
  const running = useAsyncAction({ fallback: "Could not run the check." });
  const busy = running.running;
  const error = running.error;

  useEffect(() => {
    let cancelled = false;
    customerAccessApi
      .tenants()
      .then((listed) => {
        if (!cancelled)
          setTenants(listed.filter((tenant) => tenant.enabled).map((t) => t.tenantKey));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const tenantId = typedTenant ?? tenants[0] ?? "";
  const callers = mode === "backend" ? [SERVER] : [...origins, SERVER];
  // An origin removed in step 3 since it was picked falls back to the first one listed.
  const caller = callers.includes(from) ? from : callers[0]!;

  const prove = () =>
    running.run(async () => {
      setResult(null);
      const token = sampleToken.trim();
      // The pasted token is the member's own; it isn't kept in the form.
      setSampleToken("");
      setResult(
        await customerAccessApi.prove({
          tenantId: tenantId.trim() || null,
          origin: caller === SERVER ? null : caller,
          permissionSetId: null,
          sampleToken: token || null,
        }),
      );
    });

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="prove-tenant">Customer ID</Label>
        <Input
          id="prove-tenant"
          list="prove-tenants"
          placeholder="acme"
          value={tenantId}
          disabled={!canManage || busy}
          onChange={(event) => setTenantId(event.target.value)}
        />
        <datalist id="prove-tenants">
          {tenants.map((tenant) => (
            <option key={tenant} value={tenant} />
          ))}
        </datalist>
      </div>
      <div className="space-y-1">
        <p className="text-base font-medium">Call from</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Call from">
          {callers.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={caller === option ? "default" : "outline"}
              aria-pressed={caller === option}
              disabled={!canManage || busy}
              onClick={() => setFrom(option)}
            >
              {option === SERVER ? "Your server (no origin)" : option}
            </Button>
          ))}
        </div>
      </div>
      {mode === "jwt" ? (
        <Collapsible>
          <CollapsibleTrigger className="text-base text-muted-foreground underline-offset-2 hover:underline">
            Use a real token from your app instead
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-1">
            <Label htmlFor="prove-token">Signed-in user&apos;s token</Label>
            <Textarea
              id="prove-token"
              rows={3}
              autoComplete="off"
              spellCheck={false}
              placeholder="eyJ…"
              value={sampleToken}
              disabled={!canManage || busy}
              onChange={(event) => setSampleToken(event.target.value)}
              className="font-code text-base"
            />
            <p className="text-base text-muted-foreground">
              hypequery checks it against your provider and reads the customer from it. It is
              cleared from this form when you run the check and is never stored.
            </p>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      <Button
        type="button"
        size="sm"
        loading={busy}
        disabled={!canManage || (!tenantId.trim() && !sampleToken.trim())}
        onClick={() => void prove()}
      >
        Run test
      </Button>
      {error ? <ErrorNotice message={error} /> : null}
      {result?.ok ? (
        <div role="status" className="space-y-2">
          <Callout variant="success">
            {result.rowCount} row{result.rowCount === 1 ? "" : "s"} from {result.dataset} for{" "}
            <strong>{result.tenantId}</strong>, filtered by{" "}
            <code className="font-mono">{result.tenantFilter}</code>.{" "}
            {result.via === "your-token"
              ? "Your app's token was accepted"
              : "A five-minute test token was accepted"}
            {result.origin ? ` from ${result.origin}` : " from a server"}.
            {result.registered ? ` ${result.tenantId} was new and is now registered.` : ""}
          </Callout>
          <Callout variant="success">
            A call naming no customer was refused ({result.noTenant.status}):{" "}
            {result.noTenant.message}
          </Callout>
        </div>
      ) : result ? (
        <Callout variant="destructive" role="alert">
          {result.message}
        </Callout>
      ) : null}
    </div>
  );
}
