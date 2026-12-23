"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { DocumentSkeleton } from "@/components/ui/document-skeleton";
import { customerAccessApi, type TenantLimitsView } from "@/lib/customer-access/client";
import { ErrorNotice } from "@/components/ui/error-notice";

function text(value: number | null) {
  return value === null ? "" : String(value);
}

/** A blank field is the default; anything else must be a whole number of at least 1. */
function parse(value: string): number | null | "invalid" {
  const trimmed = value.trim().replaceAll(",", "");
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : "invalid";
}

/**
 * Per-customer limits: each tenant's query rate and daily quota in this
 * project, on top of the project's and organisation's own, and
 * its embedded chat tokens a month, within the organisation's allowance.
 * Built to sit in Customer access at /settings/customers.
 */
export function TenantLimits({ canManage }: { canManage: boolean }) {
  const [view, setView] = useState<TenantLimitsView | null>(null);
  const [rate, setRate] = useState("");
  const [daily, setDaily] = useState("");
  const [chatTokens, setChatTokens] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function apply(next: TenantLimitsView) {
    setView(next);
    setRate(text(next.limits.requestsPerMinute));
    setDaily(text(next.limits.dailyExecutions));
    setChatTokens(text(next.limits.chatTokensPerMonth));
  }

  useEffect(() => {
    let active = true;
    customerAccessApi.tenantLimits().then(
      (loaded) => {
        if (active) apply(loaded);
      },
      (error: unknown) => {
        if (active)
          setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function save() {
    const requestsPerMinute = parse(rate);
    const dailyExecutions = parse(daily);
    const chatTokensPerMonth = parse(chatTokens);
    if (
      requestsPerMinute === "invalid" ||
      dailyExecutions === "invalid" ||
      chatTokensPerMonth === "invalid"
    ) {
      setMessage({ ok: false, text: "Enter whole numbers of at least 1, or leave a field blank." });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      apply(
        await customerAccessApi.saveTenantLimits({
          requestsPerMinute,
          dailyExecutions,
          chatTokensPerMonth,
        }),
      );
      setMessage({ ok: true, text: "Saved. Takes effect within a minute." });
    } catch (error) {
      setMessage({
        ok: false,
        text: error instanceof Error ? error.message : "Could not save the customer limits.",
      });
    } finally {
      setSaving(false);
    }
  }

  if (!view) {
    return message ? (
      <ErrorNotice message={message.text} />
    ) : (
      <DocumentSkeleton label="Loading limits" rows={2} />
    );
  }
  const { defaults } = view;
  return (
    <div className="space-y-4 text-base">
      <p className="text-muted-foreground">
        Each customer&apos;s API and MCP queries, whichever key or user makes them, and their
        embedded chat. A customer over a limit is refused with a retry time while your other
        customers keep working. Leave a field blank for the default.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="tenant-limits-rate" label="Queries a minute, per customer">
          <Input
            id="tenant-limits-rate"
            inputMode="numeric"
            value={rate}
            onChange={(event) => setRate(event.target.value)}
            placeholder={`Default: ${defaults.requestsPerMinute.toLocaleString("en-US")}`}
            disabled={!canManage || saving}
          />
        </Field>
        <Field id="tenant-limits-daily" label="Queries a day (UTC), per customer">
          <Input
            id="tenant-limits-daily"
            inputMode="numeric"
            value={daily}
            onChange={(event) => setDaily(event.target.value)}
            placeholder={`Default: ${defaults.dailyExecutions.toLocaleString("en-US")}`}
            disabled={!canManage || saving}
          />
        </Field>
        <Field
          id="tenant-limits-chat-tokens"
          label="Embedded chat tokens a month (UTC), per customer"
        >
          <Input
            id="tenant-limits-chat-tokens"
            inputMode="numeric"
            value={chatTokens}
            onChange={(event) => setChatTokens(event.target.value)}
            placeholder={`Default: ${defaults.chatTokensPerMonth.toLocaleString("en-US")}`}
            disabled={!canManage || saving}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canManage ? (
          <Button type="button" size="sm" loading={saving} onClick={() => void save()}>
            Save limits
          </Button>
        ) : (
          <span className="text-muted-foreground">
            Ask an organisation owner or admin to change these.
          </span>
        )}
        {message ? (
          <span
            role={message.ok ? "status" : "alert"}
            className={message.ok ? "text-success" : "text-destructive"}
          >
            {message.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}
