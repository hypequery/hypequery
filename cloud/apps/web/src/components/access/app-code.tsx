"use client";
import { useState } from "react";
import { AgentPrompt } from "@/components/ui/agent-prompt";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { DocumentSkeleton } from "@/components/ui/document-skeleton";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import { AUTH_PRESETS, presetForIssuer } from "@/lib/customer-access/auth-presets";
import {
  customerAccessApi,
  type CustomerAccessView,
  type PermissionSetSummary,
} from "@/lib/customer-access/client";
import {
  backendQuerySnippet,
  browserQuerySnippet,
  expressTokenRouteSnippet,
  nextTokenRouteSnippet,
} from "@/lib/customer-access/token-snippets";
import { useLoaded } from "@/lib/client/use-loaded";
import {
  backendAccessPrompt,
  jwtAccessPrompt,
  mintedAccessPrompt,
} from "@/lib/onboarding/agent-prompts";
import { PermissionSetPicker } from "./permission-set-picker";

/** The query the code runs: a published dataset's, or placeholders before one is. */
const queryOf = ({ customerOrigin, dataset }: CustomerAccessView) => ({
  customerOrigin,
  path: dataset?.path ?? "/api/analytics/datasets/<dataset>/query",
  body: dataset?.body ?? { measures: ["<measure>"] },
});

type PermissionSets = {
  sets: readonly PermissionSetSummary[];
  onSetsChange: (sets: readonly PermissionSetSummary[]) => void;
  canManage: boolean;
};

/** The code the member's app needs, filled with this project's values. */
export function AppCode({
  mode,
  view,
  ...sets
}: { mode: CustomerAccessMode; view: CustomerAccessView } & PermissionSets) {
  if (mode === "minted") return <TokenRouteCode view={view} {...sets} />;
  if (mode === "jwt") return <ProviderTokenCode view={view} />;
  return (
    <>
      <CopyableCodeBlock
        label="Query from your server, naming the customer"
        language="typescript"
        code={backendQuerySnippet(queryOf(view))}
      />
      <AgentPrompt prompt={backendAccessPrompt(view)} />
    </>
  );
}

function TokenRouteCode({
  view,
  sets,
  onSetsChange,
  canManage,
}: { view: CustomerAccessView } & PermissionSets) {
  const [permissionSetId, setPermissionSetId] = useState<string | null>(null);
  // Until the member picks one: the set covering every dataset, else the first.
  const permissionSet =
    sets.find((set) => set.id === permissionSetId) ??
    sets.find((set) => set.datasets === "*") ??
    sets[0];
  const route = {
    customerOrigin: view.customerOrigin,
    permissionSet: permissionSet?.name ?? "all-datasets",
  };
  const tabs = [
    { value: "next", label: "Next.js route", code: nextTokenRouteSnippet(route) },
    { value: "express", label: "Express route", code: expressTokenRouteSnippet(route) },
    {
      value: "browser",
      label: "Browser query",
      code: browserQuerySnippet({
        ...queryOf(view),
        getToken:
          'const { token } = await (await fetch("/api/hypequery-token", { method: "POST" })).json();',
      }),
    },
  ];
  return (
    <>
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
          <TabsList aria-label="Code">
            {tabs.map(({ value, label }) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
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
        {tabs.map(({ value, label, code }) => (
          <TabsContent key={value} value={value} className="mt-3">
            <CopyableCodeBlock label={label} language="typescript" code={code} />
          </TabsContent>
        ))}
      </Tabs>
      <AgentPrompt prompt={mintedAccessPrompt({ ...view, permissionSet: route.permissionSet })} />
    </>
  );
}

/** Read again on each save: mount it with a key that changes then. */
function ProviderTokenCode({ view }: { view: CustomerAccessView }) {
  const { data, error, reload } = useLoaded(customerAccessApi.readIssuer, {
    fallback: "Could not load the provider.",
  });
  if (error) return <ErrorNotice message={error} onRetry={() => void reload()} />;
  if (!data) return <DocumentSkeleton label="Loading the code" rows={4} />;
  const { issuer } = data;
  if (!issuer)
    return (
      <p className="text-base text-muted-foreground">
        Save your sign-in provider above; its code shows here.
      </p>
    );
  const preset = AUTH_PRESETS[presetForIssuer(issuer.issuer)];
  return (
    <>
      <CopyableCodeBlock
        label="Query from the browser with the user's token"
        language="typescript"
        code={browserQuerySnippet({ ...queryOf(view), getToken: preset.getToken })}
      />
      <AgentPrompt
        prompt={jwtAccessPrompt({
          ...view,
          provider: preset.id === "custom" ? "identity provider" : preset.label,
          issuer: issuer.issuer,
          audience: issuer.audience,
          tenantClaim: issuer.tenantClaim,
          getToken: preset.getToken,
        })}
      />
    </>
  );
}
