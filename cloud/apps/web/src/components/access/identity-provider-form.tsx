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
export function IdentityProviderForm({
  view,
  sets,
  onSetsChange,
  canManage,
  onSaved,
}: {
  view: CustomerAccessView;
  sets: readonly PermissionSetSummary[];
  onSetsChange: (sets: readonly PermissionSetSummary[]) => void;
  canManage: boolean;
  onSaved: (access: CustomerAccessView["access"]) => void;
}) {
  const [loaded, setLoaded] = useState<IssuerView | null>(null);
  const [showingCode, setShowingCode] = useState(false);
  const [presetId, setPresetId] = useState<AuthPresetId>("auth0");
  const [presetValues, setPresetValues] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<AuthPresetValues>(AUTH_PRESETS.auth0.build({}));
  const [claims, setClaims] = useState<KeyClaims>(NO_CLAIMS);
  const [permissionSetId, setPermissionSetId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const save = useAsyncAction({ fallback: "Could not save the provider." });
  const saving = save.running;
  const error = save.error ?? loadError;

  useEffect(() => {
    let cancelled = false;
    customerAccessApi
      .readIssuer()
      .then((current) => {
        if (cancelled) return;
        setLoaded(current);
        if (current.issuer) {
          setPresetId(presetForIssuer(current.issuer.issuer));
          setFields({
            issuer: current.issuer.issuer,
            audience: current.issuer.audience,
            jwksUri: current.issuer.jwksUri,
            tenantClaim: current.issuer.tenantClaim,
            algorithms: current.issuer.algorithms,
            maxTokenLifetimeSeconds: current.issuer.maxTokenLifetimeSeconds,
          });
          setPermissionSetId(current.issuer.defaultPermissionSetId);
          setClaims({
            roles: current.access?.roles ?? [],
            scopes: current.access?.scopes ?? [],
          });
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setLoaded({ issuer: null, health: null, access: null });
          setLoadError(failure instanceof Error ? failure.message : "Could not load the provider.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
      setLoadError(null);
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
        ...(loaded?.issuer ? { expectedRevision: loaded.issuer.revision } : {}),
      });
      const [current, recorded] = await Promise.all([
        customerAccessApi.readIssuer(),
        customerAccessApi.chooseMode("jwt"),
      ]);
      setLoaded(current);
      onSaved(recorded.access);
    });

  if (!loaded) return <DocumentSkeleton label="Loading your provider" rows={2} />;
  const disabled = !canManage || saving;
  const incomplete =
    permissionSetId === null ||
    [fields.issuer, fields.audience, fields.jwksUri, fields.tenantClaim].some(
      (value) => !value.trim() || hasPlaceholder(value),
    );
  const saved = loaded.issuer;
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
            // Remount once the saved provider loads, so its roles and scopes show.
            key={loaded?.issuer ? "saved" : "new"}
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
      {error ? <ErrorNotice message={error} /> : null}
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
