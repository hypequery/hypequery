"use client";
import { toast } from "sonner";
import Link from "next/link";
import { useState } from "react";
import { AgentPrompt } from "@/components/ui/agent-prompt";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  customerAccessApi,
  type CustomerAccessView,
  type PermissionSetSummary,
} from "@/lib/customer-access/client";
import {
  SERVER_KEY_ENV,
  backendQuerySnippet,
  browserQuerySnippet,
  expressTokenRouteSnippet,
  nextTokenRouteSnippet,
} from "@/lib/customer-access/token-snippets";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { backendAccessPrompt, mintedAccessPrompt } from "@/lib/onboarding/agent-prompts";
import { PermissionSetPicker } from "./permission-set-picker";
import {
  KeyAccessFields,
  NO_CLAIMS,
  hasKeyAccessChoices,
  type KeyClaims,
} from "@/components/credentials/key-access-fields";
import { ErrorNotice } from "@/components/ui/error-notice";

/**
 * "Our backend mints hypequery tokens" and "Only our backend calls
 * hypequery": a server key for any customer, shown once, and the server code
 * that uses it. The key never appears in browser code or a prompt.
 */
export function ServerKeySetup({
  mode,
  layout,
  view,
  sets,
  onSetsChange,
  canManage,
  onSaved,
}: {
  mode: "minted" | "backend";
  /** Settings leaves new keys to the Keys page once the mode is saved; onboarding creates one here. */
  layout: "steps" | "sections";
  view: CustomerAccessView;
  sets: readonly PermissionSetSummary[];
  onSetsChange: (sets: readonly PermissionSetSummary[]) => void;
  canManage: boolean;
  onSaved: (access: CustomerAccessView["access"]) => void;
}) {
  const [claims, setClaims] = useState<KeyClaims>(NO_CLAIMS);
  const [token, setToken] = useState<string | null>(null);
  const [permissionSetId, setPermissionSetId] = useState<string | null>(null);
  // With a key already, a new one is a second thought: its fields wait behind a button.
  const [replacing, setReplacing] = useState(false);
  const [showingCode, setShowingCode] = useState(false);
  // Both buttons record the mode: one lock, so neither starts while the other runs.
  const saving = useAsyncAction({ fallback: "Could not save customer access." });
  const busy = saving.running;
  const error = saving.error;

  const recorded = view.access.mode === mode;
  const key = recorded ? view.access.credential : null;
  const save = (createKey: boolean) =>
    saving.run(async () => {
      const result = await customerAccessApi.chooseMode(
        mode,
        createKey ? { roles: [...claims.roles], scopes: [...claims.scopes] } : undefined,
      );
      setToken(result.token ?? null);
      setReplacing(false);
      onSaved(result.access);
      // A new key shows on the page, once.
      if (!result.token) toast.success("Customer access saved");
    });

  const disabled = !canManage || busy;
  // Until the member picks one: the set covering every dataset, else the first.
  const permissionSet =
    sets.find((set) => set.id === permissionSetId) ??
    sets.find((set) => set.datasets === "*") ??
    sets[0];
  const path = view.dataset?.path ?? "/api/analytics/datasets/<dataset>/query";
  const body = view.dataset?.body ?? { measures: ["<measure>"] };
  // Settings, once the mode is saved: the key is managed in Keys, not replaced from here.
  const keysElsewhere = layout === "sections" && recorded;
  const keyFields = !keysElsewhere && (!key || replacing);
  return (
    <div className="space-y-4">
      {key ? (
        <p className="text-base text-muted-foreground">
          Server key: <span className="font-medium text-foreground">{key.label}</span>{" "}
          <code className="font-mono">{key.tokenPrefix}…</code>
          {key.active ? "" : " (revoked or expired)"}.{" "}
          <Link href="/settings/keys" className="underline underline-offset-2">
            Manage it in Keys
          </Link>
        </p>
      ) : keysElsewhere ? (
        <p className="text-base text-muted-foreground">
          <Link href="/settings/keys" className="underline underline-offset-2">
            Manage server keys in Keys
          </Link>
        </p>
      ) : null}
      {keyFields && hasKeyAccessChoices(view.keyPolicy, claims) ? (
        <section aria-label="Key access" className="space-y-2">
          <p className="text-base font-medium text-foreground">What the key can call</p>
          <KeyAccessFields
            idPrefix={`key-${mode}`}
            policy={view.keyPolicy}
            value={claims}
            onChange={setClaims}
            disabled={disabled}
          />
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {recorded ? (
          <Button
            type="button"
            size="sm"
            variant={keysElsewhere ? "outline" : "default"}
            onClick={() => setShowingCode(true)}
          >
            Server code
          </Button>
        ) : null}
        {keyFields ? (
          <Button
            type="button"
            size="sm"
            variant={recorded ? "outline" : "default"}
            loading={busy}
            disabled={disabled}
            onClick={() => void save(true)}
          >
            {key ? "Create a new server key" : "Create server key"}
          </Button>
        ) : keysElsewhere ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canManage}
            onClick={() => setReplacing(true)}
          >
            Create a new server key…
          </Button>
        )}
        {!recorded ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void save(false)}
          >
            I&apos;ll use a key I already have
          </Button>
        ) : null}
      </div>
      {error ? <ErrorNotice message={error} /> : null}
      {token ? (
        <div className="space-y-1">
          <CopyableCodeBlock label={`${SERVER_KEY_ENV} (shown once)`} code={token} wrap />
          <Callout variant="warning">
            Copy it into your server&apos;s secrets now; hypequery can&apos;t show it again. Never
            put it in browser code or a public environment variable.
          </Callout>
        </div>
      ) : null}
      <Dialog open={showingCode && recorded} onOpenChange={setShowingCode}>
        <DialogContent className="max-h-[calc(100vh-2rem)] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-lg">Server code</DialogTitle>
            <DialogDescription className="sr-only">
              {mode === "minted"
                ? `Add a token route that names the signed-in user's customer, then call it from the browser. The server key goes in ${SERVER_KEY_ENV} on your server only.`
                : `Query from your server with the key in ${SERVER_KEY_ENV}, naming the customer on each request.`}
            </DialogDescription>
          </DialogHeader>
          {mode === "minted" ? (
            <div className="space-y-3">
              {sets.length ? null : (
                <PermissionSetPicker
                  sets={sets}
                  value={permissionSetId}
                  onChange={setPermissionSetId}
                  onCreated={(created) => onSetsChange([...sets, created])}
                  disabled={!canManage}
                />
              )}
              <Tabs defaultValue="next">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <TabsList aria-label="Token route">
                    <TabsTrigger value="next">Next.js</TabsTrigger>
                    <TabsTrigger value="express">Express</TabsTrigger>
                  </TabsList>
                  {sets.length ? (
                    <Select value={permissionSet?.id ?? ""} onValueChange={setPermissionSetId}>
                      <SelectTrigger aria-label="Permission set" className="h-8 w-auto min-w-48">
                        <SelectValue placeholder="Permission set" />
                      </SelectTrigger>
                      <SelectContent>
                        {sets.map((set) => (
                          <SelectItem key={set.id} value={set.id}>
                            {set.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                </div>
                {(["next", "express"] as const).map((framework) => (
                  <TabsContent key={framework} value={framework} className="mt-3">
                    <CopyableCodeBlock
                      label="1. Token route on your server"
                      language="typescript"
                      code={(framework === "next"
                        ? nextTokenRouteSnippet
                        : expressTokenRouteSnippet)({
                        customerOrigin: view.customerOrigin,
                        permissionSet: permissionSet?.name ?? "all-datasets",
                      })}
                    />
                  </TabsContent>
                ))}
              </Tabs>
              <CopyableCodeBlock
                label="2. Query from the browser with that token"
                language="typescript"
                code={browserQuerySnippet({
                  customerOrigin: view.customerOrigin,
                  path,
                  body,
                  getToken:
                    'const { token } = await (await fetch("/api/hypequery-token", { method: "POST" })).json();',
                })}
              />
              <AgentPrompt
                prompt={mintedAccessPrompt({
                  customerOrigin: view.customerOrigin,
                  dataset: view.dataset,
                  permissionSet: permissionSet?.name ?? "all-datasets",
                })}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <CopyableCodeBlock
                label="Query from your server, naming the customer"
                language="typescript"
                code={backendQuerySnippet({ customerOrigin: view.customerOrigin, path, body })}
              />
              <AgentPrompt
                prompt={backendAccessPrompt({
                  customerOrigin: view.customerOrigin,
                  dataset: view.dataset,
                })}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
