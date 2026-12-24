"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormStatus } from "@/components/ui/form-status";
import { Input } from "@/components/ui/input";
import { DocumentSkeleton } from "@/components/ui/document-skeleton";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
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
  const { data, error, reload } = useLoaded(customerAccessApi.tenantLimits, {
    fallback: "Could not load the customer limits.",
  });
  if (data) return <TenantLimitsForm initial={data} canManage={canManage} />;
  return error ? (
    <ErrorNotice message={error} onRetry={() => void reload()} />
  ) : (
    <DocumentSkeleton label="Loading limits" rows={2} />
  );
}

function TenantLimitsForm({
  initial: { limits, defaults },
  canManage,
}: {
  initial: TenantLimitsView;
  canManage: boolean;
}) {
  const [rate, setRate] = useState(text(limits.requestsPerMinute));
  const [daily, setDaily] = useState(text(limits.dailyExecutions));
  const [chatTokens, setChatTokens] = useState(text(limits.chatTokensPerMonth));
  const [justSaved, setJustSaved] = useState(false);
  const saving = useAsyncAction({ fallback: "Could not save the customer limits." });
  const disabled = !canManage || saving.running;

  function save() {
    setJustSaved(false);
    return saving.run(async () => {
      const requestsPerMinute = parse(rate);
      const dailyExecutions = parse(daily);
      const chatTokensPerMonth = parse(chatTokens);
      if (
        requestsPerMinute === "invalid" ||
        dailyExecutions === "invalid" ||
        chatTokensPerMonth === "invalid"
      )
        throw new Error("Enter whole numbers of at least 1, or leave a field blank.");
      const saved = await customerAccessApi.saveTenantLimits({
        requestsPerMinute,
        dailyExecutions,
        chatTokensPerMonth,
      });
      setRate(text(saved.limits.requestsPerMinute));
      setDaily(text(saved.limits.dailyExecutions));
      setChatTokens(text(saved.limits.chatTokensPerMonth));
      setJustSaved(true);
    });
  }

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
            disabled={disabled}
          />
        </Field>
        <Field id="tenant-limits-daily" label="Queries a day (UTC), per customer">
          <Input
            id="tenant-limits-daily"
            inputMode="numeric"
            value={daily}
            onChange={(event) => setDaily(event.target.value)}
            placeholder={`Default: ${defaults.dailyExecutions.toLocaleString("en-US")}`}
            disabled={disabled}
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
            disabled={disabled}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canManage ? (
          <Button type="button" size="sm" loading={saving.running} onClick={() => void save()}>
            Save limits
          </Button>
        ) : (
          <span className="text-muted-foreground">
            Ask an organisation owner or admin to change these.
          </span>
        )}
        <FormStatus
          error={saving.error}
          success={justSaved ? "Saved. Takes effect within a minute." : null}
        />
      </div>
    </div>
  );
}
