"use client";
import { useEffect, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AUTH_PRESET_IDS,
  AUTH_PRESETS,
  hasPlaceholder,
  presetComplete,
  presetForIssuer,
  rebuildPresetFields,
  type AuthPresetId,
  type AuthPresetValues,
} from "@/lib/customer-access/auth-presets";
import {
  customerAccessApi,
  type CustomerAccessView,
  type IssuerView,
  type PermissionSetSummary,
} from "@/lib/customer-access/client";
import { browserQuerySnippet } from "@/lib/customer-access/token-snippets";
import { jwtAccessPrompt } from "@/lib/onboarding/agent-prompts";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import { PermissionSetPicker } from "./permission-set-picker";
import {
  KeyAccessFields,
  NO_CLAIMS,
  hasKeyAccessChoices,
  type KeyClaims,
} from "@/components/credentials/key-access-fields";
import { DocumentSkeleton } from "@/components/ui/document-skeleton";
import { ErrorNotice } from "@/components/ui/error-notice";

const FIELD_LABELS = {
  issuer: "Issuer (iss)",
  audience: "Audience (aud)",
  jwksUri: "JWKS URL",
  tenantClaim: "Customer claim",
} as const;

/**
 * "We issue JWTs": a provider preset fills the issuer, key set, audience and
 * customer claim; saving writes the issuer without an API key, so the app keeps
 * its own credential for it, and records the mode.
 */
export function IdentityProviderForm(props: ProviderFormProps) {
  const { data, setData, error, reload } = useLoaded(customerAccessApi.readIssuer, {
    fallback: "Could not load the provider.",
  });
  if (data) return <ProviderForm {...props} loaded={data} onLoaded={setData} />;
  // Never a blank form here: saving one would replace a provider that's already set up.
  return error ? (
    <ErrorNotice message={error} onRetry={() => void reload()} />
  ) : (
    <DocumentSkeleton label="Loading your provider" rows={2} />
  );
}

type ProviderFormProps = {
  view: CustomerAccessView;
  sets: readonly PermissionSetSummary[];
  onSetsChange: (sets: readonly PermissionSetSummary[]) => void;
  canManage: boolean;
  onSaved: (access: CustomerAccessView["access"]) => void;
};

function ProviderForm({
  view,
  sets,
  onSetsChange,
  canManage,
  onSaved,
  loaded,
  onLoaded,
}: ProviderFormProps & { loaded: IssuerView; onLoaded: (loaded: IssuerView) => void }) {
  const saved = loaded.issuer;
  const [showingCode, setShowingCode] = useState(false);
  const [presetId, setPresetId] = useState<AuthPresetId>(
    saved ? presetForIssuer(saved.issuer) : "auth0",
  );
  const [presetValues, setPresetValues] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<AuthPresetValues>(saved ?? AUTH_PRESETS.auth0.build({}));
  const [claims, setClaims] = useState<KeyClaims>({
    ...NO_CLAIMS,
    ...(saved && loaded.access ? { roles: loaded.access.roles, scopes: loaded.access.scopes } : {}),
  });
  const [permissionSetId, setPermissionSetId] = useState(saved?.defaultPermissionSetId ?? null);
  const save = useAsyncAction({ fallback: "Could not save the provider." });
  const saving = save.running;

  useEffect(() => {
    if (permissionSetId !== null || sets.length === 0) return;
    const preferred = sets.find((set) => set.datasets === "*") ?? sets[0]!;
    const timer = window.setTimeout(() => setPermissionSetId(preferred.id), 0);
    return () => window.clearTimeout(timer);
  }, [sets, permissionSetId]);

  const preset = AUTH_PRESETS[presetId];
  const choosePreset = (id: AuthPresetId) => {
    setPresetId(id);
    setPresetValues({});
    setFields(AUTH_PRESETS[id].build({}));
  };
  const setPresetValue = (key: string, value: string) => {
    const next = { ...presetValues, [key]: value };
    setFields(rebuildPresetFields(preset, presetValues, next, fields));
    setPresetValues(next);
  };

  const saveProvider = () =>
    save.run(async () => {
      await customerAccessApi.saveIssuer({
        issuer: fields.issuer.trim(),
        audience: fields.audience.trim(),
        jwksUri: fields.jwksUri.trim(),
        algorithms: fields.algorithms,
        tenantClaim: fields.tenantClaim.trim(),
        defaultPermissionSetId: permissionSetId,
        maxTokenLifetimeSeconds: fields.maxTokenLifetimeSeconds,
        roles: [...claims.roles],
        scopes: [...claims.scopes],
        ...(saved ? { expectedRevision: saved.revision } : {}),
      });
      const [current, recorded] = await Promise.all([
        customerAccessApi.readIssuer(),
        customerAccessApi.chooseMode("jwt"),
      ]);
      onLoaded(current);
      onSaved(recorded.access);
    });

  const disabled = !canManage || saving;
  const incomplete =
    permissionSetId === null ||
    [fields.issuer, fields.audience, fields.jwksUri, fields.tenantClaim].some(
      (value) => !value.trim() || hasPlaceholder(value),
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Identity provider">
        {AUTH_PRESET_IDS.map((id) => (
          <Button
            key={id}
            type="button"
            size="sm"
            variant={presetId === id ? "default" : "outline"}
            aria-pressed={presetId === id}
            disabled={disabled}
            onClick={() => choosePreset(id)}
          >
            {AUTH_PRESETS[id].label}
          </Button>
        ))}
      </div>
      <p className="text-base text-muted-foreground">{preset.note}</p>
      {preset.fields.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {preset.fields.map((field) => (
            <div key={field.key} className="space-y-1">
              <Label htmlFor={`preset-${field.key}`}>{field.label}</Label>
              <Input
                id={`preset-${field.key}`}
                placeholder={field.placeholder}
                value={presetValues[field.key] ?? ""}
                disabled={disabled}
                onChange={(event) => setPresetValue(field.key, event.target.value)}
              />
            </div>
          ))}
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {(Object.keys(FIELD_LABELS) as (keyof typeof FIELD_LABELS)[]).map((key) => (
          <div key={key} className="space-y-1">
            <Label htmlFor={`issuer-${key}`}>{FIELD_LABELS[key]}</Label>
            <Input
              id={`issuer-${key}`}
              value={fields[key]}
              disabled={disabled}
              onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
            />
          </div>
        ))}
      </div>
      <PermissionSetPicker
        sets={sets}
        value={permissionSetId}
        onChange={setPermissionSetId}
        onCreated={(created) => onSetsChange([...sets, created])}
        disabled={disabled}
      />
      {hasKeyAccessChoices(view.keyPolicy, claims) ? (
        <section aria-label="Sign-in access" className="space-y-2">
          <p className="text-base font-medium text-foreground">What signed-in users can call</p>
          <KeyAccessFields
            idPrefix="issuer"
            policy={view.keyPolicy}
            value={claims}
            onChange={setClaims}
            disabled={disabled}
          />
        </section>
      ) : null}
      {saved && loaded.access && !loaded.access.managed ? (
        <Callout>
          Sign-ins act under one of your API keys today. Saving here switches them to a credential
          hypequery keeps for this provider, with the roles and scopes above.
        </Callout>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          loading={saving}
          disabled={disabled || incomplete}
          onClick={() => void saveProvider()}
        >
          {saved ? "Save provider" : "Save and use JWTs"}
        </Button>
        {incomplete ? (
          <span className="text-base text-muted-foreground">
            {permissionSetId === null
              ? "Choose a permission set first."
              : presetComplete(preset, presetValues)
                ? "Fill in every field above."
                : `Enter your ${preset.fields.map((field) => field.label).join(" and ")}.`}
          </span>
        ) : null}
      </div>
      {save.error ? <ErrorNotice message={save.error} /> : null}
      {saved && loaded.health ? (
        loaded.health.credential === "active" && loaded.health.permissionSet === "ok" ? (
          <Callout variant="success">
            hypequery accepts tokens from {saved.issuer} for {saved.audience}; the customer comes
            from {saved.tenantClaim}.
          </Callout>
        ) : (
          <Callout variant="warning">
            {loaded.health.credential !== "active"
              ? "The credential sign-ins act under was revoked, so every token is refused. Save the provider again to fix it."
              : "No permission set applies to sign-ins. Choose one and save again."}
          </Callout>
        )
      ) : null}
      {saved && view.access.mode === "jwt" ? (
        <>
          <Button type="button" size="sm" variant="outline" onClick={() => setShowingCode(true)}>
            Set up your app
          </Button>
          <Dialog open={showingCode} onOpenChange={setShowingCode}>
            <DialogContent className="max-h-[calc(100vh-2rem)] max-w-3xl overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="text-lg">Set up your app</DialogTitle>
                <DialogDescription>
                  Send the signed-in user&apos;s {preset.id === "custom" ? "" : `${preset.label} `}
                  token with each request; hypequery reads the customer from {saved.tenantClaim}.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <CopyableCodeBlock
                  label="Query from the browser with the user's token"
                  language="typescript"
                  code={browserQuerySnippet({
                    customerOrigin: view.customerOrigin,
                    path: view.dataset?.path ?? "/api/analytics/datasets/<dataset>/query",
                    body: view.dataset?.body ?? { measures: ["<measure>"] },
                    getToken: preset.getToken,
                  })}
                />
                <AgentPrompt
                  prompt={jwtAccessPrompt({
                    customerOrigin: view.customerOrigin,
                    dataset: view.dataset,
                    provider: preset.id === "custom" ? "identity provider" : preset.label,
                    issuer: saved.issuer,
                    audience: saved.audience,
                    tenantClaim: saved.tenantClaim,
                    getToken: preset.getToken,
                  })}
                />
              </div>
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </div>
  );
}
