"use client";

import { useEffect, useState } from "react";
import { RiCloseLine as X } from "@remixicon/react";

import { IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorNotice } from "@/components/ui/error-notice";

export type TenantOption = { readonly tenantKey: string; readonly displayName: string };
export type TenantChoice =
  | { readonly kind: "internal" }
  | { readonly kind: "customers"; readonly tenants: readonly TenantOption[] };

/** At most this many customers per grant, as the credential's tenant list allows. */
export const MAX_GRANT_TENANTS = 32;

/**
 * Picks the customers an MCP connection may query, from the
 * project's registry, or none at all: "Internal data only" reaches only
 * datasets without a customer key.
 */
export function TenantPicker({
  oauthQuery,
  value,
  onChange,
  disabled,
}: {
  oauthQuery: string;
  value: TenantChoice;
  onChange: (value: TenantChoice) => void;
  disabled?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<readonly TenantOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped by "Try again" to load the customers again.
  const [attempt, setAttempt] = useState(0);
  const selected = value.kind === "customers" ? value.tenants : [];
  const pickingCustomers = value.kind === "customers";

  useEffect(() => {
    if (!pickingCustomers) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/oauth/authorize/tenants", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ oauthQuery, search }),
          signal: controller.signal,
        });
        const result = (await response.json()) as {
          tenants?: TenantOption[];
          error?: string;
        };
        if (!response.ok || !result.tenants) throw new Error(result.error);
        setOptions(result.tenants);
        setError(null);
      } catch (requestError) {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error && requestError.message
            ? requestError.message
            : "Could not load customers.",
        );
      }
    }, 200);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [oauthQuery, search, pickingCustomers, attempt]);

  function toggle(option: TenantOption) {
    const has = selected.some((tenant) => tenant.tenantKey === option.tenantKey);
    const tenants = has
      ? selected.filter((tenant) => tenant.tenantKey !== option.tenantKey)
      : [...selected, option].slice(0, MAX_GRANT_TENANTS);
    onChange({ kind: "customers", tenants });
  }

  return (
    <fieldset className="block" disabled={disabled}>
      <legend className="text-foreground">Customer data</legend>
      <RadioGroup
        className="mt-2"
        value={value.kind}
        onValueChange={(kind) =>
          onChange(kind === "internal" ? { kind: "internal" } : { kind: "customers", tenants: [] })
        }
      >
        <label className="flex items-start gap-2">
          <RadioGroupItem value="internal" aria-label="Internal data only" className="mt-0.5" />
          <span>
            <span className="text-foreground">Internal data only</span>
            <span className="block text-text-dim">
              Datasets that aren&apos;t split by customer. No customer&apos;s rows.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <RadioGroupItem value="customers" aria-label="Chosen customers" className="mt-0.5" />
          <span>
            <span className="text-foreground">Chosen customers</span>
            <span className="block text-text-dim">
              Up to {MAX_GRANT_TENANTS}. With several, the client names one per request.
            </span>
          </span>
        </label>
      </RadioGroup>

      {pickingCustomers ? (
        <div className="mt-3 space-y-2">
          {selected.length > 0 ? (
            <ul aria-label="Chosen customers" className="flex flex-wrap gap-1.5">
              {selected.map((tenant) => (
                <li
                  key={tenant.tenantKey}
                  className="flex items-center gap-1 rounded-md bg-border/40 py-0.5 pl-2 pr-1"
                >
                  <span className="max-w-40 truncate" title={tenant.tenantKey}>
                    {tenant.displayName}
                  </span>
                  <IconButton
                    type="button"
                    variant="ghost"
                    tooltip={`Remove ${tenant.displayName}`}
                    onClick={() => toggle(tenant)}
                    className="size-5 rounded text-text-dim hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </IconButton>
                </li>
              ))}
            </ul>
          ) : null}
          <SearchInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search customers by name or ID"
            aria-label="Search customers"
          />
          {error ? (
            <ErrorNotice message={error} onRetry={() => setAttempt((value) => value + 1)} />
          ) : options === null ? (
            <div role="status" aria-label="Loading customers" className="space-y-2">
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} className="h-9 w-full" />
              ))}
            </div>
          ) : options.length === 0 ? (
            <p className="text-text-dim">
              {search
                ? "No enabled customer matches."
                : "No customers are registered in this project yet."}
            </p>
          ) : (
            <ul className="max-h-44 overflow-y-auto border-y border-border">
              {options.map((option) => (
                <li key={option.tenantKey}>
                  <label className="flex cursor-pointer items-center gap-2 py-1.5">
                    <Checkbox
                      checked={selected.some((tenant) => tenant.tenantKey === option.tenantKey)}
                      onChange={() => toggle(option)}
                    />
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {option.displayName}
                    </span>
                    <span className="truncate font-mono text-text-dim">{option.tenantKey}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </fieldset>
  );
}
