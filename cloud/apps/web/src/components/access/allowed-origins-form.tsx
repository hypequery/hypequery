"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form-status";
import { Label } from "@/components/ui/label";
import { RadioCard } from "@/components/ui/radio-card";
import { RadioGroup } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { customerAccessApi, type EmbedSettingsView } from "@/lib/customer-access/client";

/** Development's usual origin, offered until the project lists any. */
export const DEVELOPMENT_ORIGIN = "http://localhost:3000";

/**
 * The origins whose pages may call the customer origin with a user's token.
 */
export function AllowedOriginsForm({
  settings,
  canManage,
  onSaved,
}: {
  settings: EmbedSettingsView;
  canManage: boolean;
  onSaved: (settings: EmbedSettingsView) => void;
}) {
  const [text, setText] = useState(
    settings.allowedOrigins.length ? settings.allowedOrigins.join("\n") : DEVELOPMENT_ORIGIN,
  );
  const saving = useAsyncAction({ fallback: "Could not save the origins." });
  const [justSaved, setJustSaved] = useState(false);
  const save = () => {
    setJustSaved(false);
    return saving.run(async () => {
      onSaved(
        await customerAccessApi.saveSettings({
          allowedOrigins: text.split(/\s+/).filter(Boolean),
          expectedRevision: settings.revision,
          tenantRegistration: settings.tenantRegistration,
        }),
      );
      setJustSaved(true);
    });
  };
  // Nothing listed yet: the prefilled development origin isn't saved.
  const unsaved = settings.allowedOrigins.length === 0;
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="allowed-origins">Allowed origins, one per line</Label>
        <Textarea
          id="allowed-origins"
          rows={3}
          value={text}
          disabled={!canManage || saving.running}
          onChange={(event) => setText(event.target.value)}
          className="font-mono text-base"
        />
        <p className="text-base text-muted-foreground">
          Like https://app.acme.com or https://*.acme.com. Use https, except for localhost. Server
          calls carry no origin and aren&apos;t affected.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          loading={saving.running}
          disabled={!canManage}
          onClick={() => void save()}
        >
          {unsaved ? "Allow these origins" : "Save origins"}
        </Button>
        {unsaved ? (
          <span className="text-base text-muted-foreground">
            No origin is allowed yet, so browsers are refused.
          </span>
        ) : null}
        <FormStatus error={saving.error} success={justSaved ? "Saved." : null} />
      </div>
    </div>
  );
}

/** How a project admits a customer ID that has not been seen before. */
export function TenantRegistrationForm({
  settings,
  canManage,
  onSaved,
}: {
  settings: EmbedSettingsView;
  canManage: boolean;
  onSaved: (settings: EmbedSettingsView) => void;
}) {
  const [registration, setRegistration] = useState<"automatic" | "listed">(
    settings.tenantRegistration,
  );
  const saving = useAsyncAction({ fallback: "Could not save customer registration." });
  const [justSaved, setJustSaved] = useState(false);
  const save = () => {
    setJustSaved(false);
    return saving.run(async () => {
      onSaved(
        await customerAccessApi.saveSettings({
          allowedOrigins: settings.allowedOrigins,
          expectedRevision: settings.revision,
          tenantRegistration: registration,
        }),
      );
      setJustSaved(true);
    });
  };

  return (
    <div className="space-y-3">
      <RadioGroup
        value={registration}
        onValueChange={(next) => {
          if (next === "automatic" || next === "listed") setRegistration(next);
        }}
        disabled={!canManage || saving.running}
        aria-label="How customers are registered"
        className="grid gap-2 sm:grid-cols-2"
      >
        <RadioCard
          id="customer-registration-listed"
          value="listed"
          title="Registered customers only"
          selected={registration === "listed"}
        />
        <RadioCard
          id="customer-registration-automatic"
          value="automatic"
          title="Register on first sign-in"
          selected={registration === "automatic"}
        />
      </RadioGroup>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          loading={saving.running}
          disabled={!canManage || registration === settings.tenantRegistration}
          onClick={() => void save()}
        >
          Save registration
        </Button>
        <FormStatus error={saving.error} success={justSaved ? "Saved." : null} />
      </div>
    </div>
  );
}
