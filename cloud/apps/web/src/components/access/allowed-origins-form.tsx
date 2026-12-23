"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioCard } from "@/components/ui/radio-card";
import { RadioGroup } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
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
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await customerAccessApi.saveSettings({
        allowedOrigins: text.split(/\s+/).filter(Boolean),
        expectedRevision: settings.revision,
        tenantRegistration: settings.tenantRegistration,
      });
      onSaved(saved);
      setMessage({ ok: true, text: "Saved." });
    } catch (failure) {
      setMessage({
        ok: false,
        text: failure instanceof Error ? failure.message : "Could not save the origins.",
      });
    } finally {
      setSaving(false);
    }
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
          disabled={!canManage || saving}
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
          loading={saving}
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
        {message ? (
          <span
            role={message.ok ? "status" : "alert"}
            className={message.ok ? "text-base text-success" : "text-base text-destructive"}
          >
            {message.text}
          </span>
        ) : null}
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
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await customerAccessApi.saveSettings({
        allowedOrigins: settings.allowedOrigins,
        expectedRevision: settings.revision,
        tenantRegistration: registration,
      });
      onSaved(saved);
      setMessage({ ok: true, text: "Saved." });
    } catch (failure) {
      setMessage({
        ok: false,
        text: failure instanceof Error ? failure.message : "Could not save customer registration.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <RadioGroup
        value={registration}
        onValueChange={(next) => {
          if (next === "automatic" || next === "listed") setRegistration(next);
        }}
        disabled={!canManage || saving}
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
          loading={saving}
          disabled={!canManage || registration === settings.tenantRegistration}
          onClick={() => void save()}
        >
          Save registration
        </Button>
        {message ? (
          <span
            role={message.ok ? "status" : "alert"}
            className={message.ok ? "text-base text-success" : "text-base text-destructive"}
          >
            {message.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}
