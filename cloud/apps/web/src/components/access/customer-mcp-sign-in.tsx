"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ExternalLink } from "@/components/ui/external-link";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageSection } from "@/components/ui/page-section";
import { Skeleton } from "@/components/ui/skeleton";
import { CUSTOMER_ACCESS_DOCS } from "@/lib/customer-access/access-mode";
import {
  customerAccessApi,
  type TenantSignInView as SignInSettings,
} from "@/lib/customer-access/client";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { cn } from "@/lib/utils";

/** A value to paste elsewhere: read-only, with a copy button. */
function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <Field id={id} label={label}>
      <div className="flex gap-2">
        <Input id={id} value={value} readOnly className="font-mono" />
        <CopyButton value={value} label={`Copy ${label}`} iconOnly variant="outline" />
      </div>
    </Field>
  );
}

/** On or Off, as a pill beside the section's title. */
function Status({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-xs font-medium",
        on ? "bg-success/10 text-success" : "bg-muted text-muted-foreground",
      )}
    >
      {on ? "On" : "Off"}
    </span>
  );
}

/** The section, its buttons beside the title. */
function McpSection({ actions, children }: { actions?: ReactNode; children?: ReactNode }) {
  return (
    <PageSection
      id="customer-mcp-sign-in-heading"
      title="Customer sign-in for MCP"
      size="section"
      description={
        <>
          Let your customers&apos; users connect an MCP client and sign in with your login.{" "}
          <ExternalLink
            href={`${CUSTOMER_ACCESS_DOCS}#customer-sign-in-for-mcp`}
            className="text-foreground underline"
          >
            Learn more
          </ExternalLink>
        </>
      }
      actions={actions}
    >
      {children}
    </PageSection>
  );
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

/**
 * Customer sign-in for MCP: your customers' users connect an MCP
 * client and sign in through your own identity provider. Project-wide, so it
 * sits in Settings › Customer access › Setup beside how your app knows who's signed
 * in; each customer's connected users are on that customer's page.
 */
export function CustomerMcpSignIn({ canManage }: { canManage: boolean }) {
  const [settings, setSettings] = useState<SignInSettings | null>(null);
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  // Saving and turning off share one lock: neither starts while the other runs.
  const action = useAsyncAction();
  const busy = action.running;

  const apply = useCallback((next: SignInSettings) => {
    setSettings(next);
    setIssuer(next.client?.issuer ?? "");
    setClientId(next.client?.clientId ?? "");
    setClientSecret("");
  }, []);

  const load = useCallback(() => {
    setLoadError(null);
    customerAccessApi
      .tenantSignIn()
      .then(apply)
      .catch((failure: unknown) => setLoadError(errorMessage(failure)));
  }, [apply]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  function save() {
    return action.run(async () => {
      // The save answers with the client only; the URLs stay as loaded.
      const saved = await customerAccessApi.saveTenantSignIn({
        issuer,
        clientId,
        ...(clientSecret ? { clientSecret } : {}),
        ...(settings?.client ? { expectedRevision: settings.client.revision } : {}),
      });
      apply({ ...settings, ...saved });
      setConfiguring(false);
    });
  }

  function turnOff() {
    return action.run(async () => {
      await customerAccessApi.removeTenantSignIn();
      apply({ ...settings, client: null });
      setConfirmingOff(false);
    });
  }

  if (!settings) {
    return (
      <McpSection>
        {loadError ? (
          <ErrorNotice message={loadError} onRetry={load} />
        ) : (
          <div role="status" aria-label="Loading MCP sign-in" aria-busy="true">
            <span className="sr-only">Loading MCP sign-in…</span>
            <Skeleton aria-hidden="true" className="h-9 w-full" />
          </div>
        )}
      </McpSection>
    );
  }

  const on = settings.client !== null;
  const open = () => {
    // Each opening starts from what's saved, not from edits left in a closed dialog.
    apply(settings);
    action.reset();
    setConfiguring(true);
  };
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {on || !canManage ? <Status on={on} /> : null}
      {canManage ? (
        <Button size="sm" type="button" variant={on ? "outline" : "default"} onClick={open}>
          {on ? "Configure" : "Set up"}
        </Button>
      ) : on ? (
        <Button size="sm" type="button" variant="outline" onClick={open}>
          View
        </Button>
      ) : null}
      {canManage && on ? (
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            action.reset();
            setConfirmingOff(true);
          }}
          disabled={busy}
        >
          Turn off
        </Button>
      ) : null}
      {/* Both dialogs portal out; here they add nothing to the section's body. */}
      <Dialog open={configuring} onOpenChange={setConfiguring}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-lg">Customer sign-in for MCP</DialogTitle>
            <DialogDescription className="sr-only">
              Register a web app with your identity provider using the redirect URI, then enter its
              issuer and client.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-base">
            {settings.redirectUri ? (
              <CopyField
                id="tenant-signin-redirect-uri"
                label="Redirect URI"
                value={settings.redirectUri}
              />
            ) : null}
            <Field id="tenant-signin-issuer" label="Issuer">
              <Input
                id="tenant-signin-issuer"
                value={issuer}
                onChange={(event) => setIssuer(event.target.value)}
                placeholder="https://acme.eu.auth0.com/"
                disabled={!canManage || busy}
                className="font-mono"
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="tenant-signin-client-id" label="Client ID">
                <Input
                  id="tenant-signin-client-id"
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  disabled={!canManage || busy}
                  className="font-mono"
                />
              </Field>
              <Field id="tenant-signin-client-secret" label="Client secret">
                <Input
                  id="tenant-signin-client-secret"
                  type="password"
                  value={clientSecret}
                  onChange={(event) => setClientSecret(event.target.value)}
                  placeholder={on ? "Saved. Leave blank to keep it." : ""}
                  autoComplete="off"
                  disabled={!canManage || busy}
                  className="font-mono"
                />
              </Field>
            </div>
            {action.error && !confirmingOff ? <ErrorNotice message={action.error} /> : null}
            {canManage ? (
              <Button
                size="sm"
                type="button"
                onClick={() => void save()}
                loading={busy && !confirmingOff}
                disabled={!issuer || !clientId}
              >
                {on ? "Save" : "Turn on sign-in"}
              </Button>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmingOff}
        title="Turn off customer sign-in for MCP?"
        description="Every customer user connected through it is signed out on their next MCP call, and no one can sign in until you turn it on again."
        error={confirmingOff ? action.error : null}
        confirmLabel="Turn off and disconnect everyone"
        pendingLabel="Turning off…"
        destructive
        pending={busy}
        onConfirm={() => void turnOff()}
        onCancel={() => setConfirmingOff(false)}
      />
    </div>
  );

  // The URL shows either way: server keys naming a customer use it too, sign-in or not.
  return (
    <McpSection actions={actions}>
      {settings.mcpUrl || on ? (
        <div className="grid gap-3 text-base sm:grid-cols-2">
          {settings.mcpUrl ? (
            <CopyField id="tenant-signin-mcp-url" label="MCP URL" value={settings.mcpUrl} />
          ) : null}
          {on ? (
            <Field id="tenant-signin-issuer-saved" label="Identity provider">
              <Input
                id="tenant-signin-issuer-saved"
                value={settings.client?.issuer ?? ""}
                readOnly
                className="font-mono"
              />
            </Field>
          ) : null}
        </div>
      ) : null}
    </McpSection>
  );
}
