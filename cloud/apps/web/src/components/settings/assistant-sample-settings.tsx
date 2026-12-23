"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioCard } from "@/components/ui/radio-card";
import { RadioGroup } from "@/components/ui/radio-group";
import {
  DEFAULT_SAMPLE_POLICY,
  sendColumnSamples,
  type SamplePolicy,
} from "@hypequery/onboard-engine/sample-policy";
import { ErrorNotice } from "@/components/ui/error-notice";

type Column = {
  table: string;
  column: string;
  detected: boolean;
  patterns: string[];
  samples: string[];
  sampled: boolean;
};

const MODES: readonly { value: SamplePolicy["mode"]; title: string; description: string }[] = [
  {
    value: "detected",
    title: "All but personal-looking columns",
    description: "Recommended. Emails, names, phone numbers and tokens are held back.",
  },
  {
    value: "all",
    title: "All columns",
    description: "Best field names and descriptions; personal data may reach the assistant.",
  },
  {
    value: "none",
    title: "None",
    description: "The assistant works from column names and types alone.",
  },
];

/**
 * Which example values the assistant may read from the connected database
 * (decision 0014): a few per column, so it names and describes fields well
 * when it drafts and checks the data model. Choices save as they are made.
 */
export function AssistantSampleSettings({ connected }: { connected: boolean }) {
  const [policy, setPolicy] = useState<SamplePolicy | null>(null);
  const [columns, setColumns] = useState<Column[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [canManage, setCanManage] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/clickhouse/sample-policy", { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not load these settings.");
        if (active) {
          setPolicy(result.policy ?? DEFAULT_SAMPLE_POLICY);
          setCanManage(result.canManage !== false);
        }
      })
      .catch((failure: unknown) => {
        if (active)
          setError(failure instanceof Error ? failure.message : "Could not load these settings.");
      });
    return () => {
      active = false;
    };
  }, []);

  /** Saves at once; the choice shows straight away and rolls back if the save fails. */
  async function save(next: SamplePolicy) {
    const previous = policy;
    setPolicy(next);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/clickhouse/sample-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save.");
      setPolicy(result.policy);
    } catch (failure) {
      setPolicy(previous);
      setError(failure instanceof Error ? failure.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/clickhouse/sample-policy", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not check the columns.");
      setColumns(result.columns);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not check the columns.");
    } finally {
      setBusy(false);
    }
  }

  const sends = (column: Column) =>
    policy ? sendColumnSamples(policy, column.table, column.column, column.detected) : false;
  const toggle = (column: Column, send: boolean) =>
    policy &&
    void save({
      ...policy,
      overrides: [
        ...policy.overrides.filter(
          (item) => item.table !== column.table || item.column !== column.column,
        ),
        { table: column.table, column: column.column, send },
      ],
    });
  const editable = canManage && policy !== null && !busy;
  const detected = columns?.filter((column) => column.detected) ?? [];
  const others = columns?.filter((column) => !column.detected) ?? [];

  const row = (column: Column) => (
    <li key={`${column.table}.${column.column}`} className="flex items-start gap-3 py-2.5">
      <Checkbox
        aria-label={`Send examples from ${column.table}.${column.column}`}
        disabled={!editable || policy?.mode === "none"}
        checked={sends(column)}
        onChange={(event) => toggle(column, event.target.checked)}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <p className="font-mono text-foreground">
          {column.table}.{column.column}
        </p>
        <p className="text-muted-foreground">
          {column.detected
            ? `Looks like ${column.patterns.join(", ") || "personal data, from its name"}`
            : column.sampled
              ? "Nothing personal found in its values"
              : "Not sampled; checked by name only"}
        </p>
        {column.samples.length ? (
          <p className="mt-0.5 truncate font-mono text-text-dim">{column.samples.join(" · ")}</p>
        ) : null}
      </div>
    </li>
  );

  return (
    <section aria-labelledby="sample-values-heading" className="space-y-3 text-base">
      <div className="space-y-1">
        <h4 id="sample-values-heading" className="text-lg font-semibold text-foreground">
          Example values
        </h4>
        <p className="text-muted-foreground">
          When the assistant drafts and checks your data model, it reads a few example values per
          column (like &ldquo;EMEA&rdquo; or &ldquo;pro&rdquo;) to name and describe fields well.
          Choose which columns it may read them from. This applies while it sets up and edits the
          model; when it answers a question, it reads the rows its query returns.
        </p>
      </div>
      <RadioGroup
        value={policy?.mode ?? ""}
        onValueChange={(mode) =>
          policy && void save({ ...policy, mode: mode as SamplePolicy["mode"] })
        }
        disabled={!editable}
        aria-label="Example values sent to the assistant"
        className="grid gap-2 sm:grid-cols-3"
      >
        {MODES.map((mode) => (
          <RadioCard
            key={mode.value}
            id={`sample-mode-${mode.value}`}
            value={mode.value}
            title={mode.title}
            description={mode.description}
            selected={policy?.mode === mode.value}
          />
        ))}
      </RadioGroup>
      {policy && policy.mode !== "none" ? (
        columns === null ? (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void check()}
            disabled={!connected || busy}
          >
            See which columns are held back
          </Button>
        ) : (
          <div className="space-y-1">
            <p className="font-medium text-foreground">
              {detected.length
                ? `${detected.length} column${detected.length === 1 ? "" : "s"} look${detected.length === 1 ? "s" : ""} personal`
                : "No column looks personal"}
            </p>
            <p className="text-muted-foreground">
              Detection reads column names and a sample of values, including JSON; it can&apos;t
              check every row. Tick a column to let the assistant read its examples.
            </p>
            {detected.length ? (
              <ul className="divide-y divide-border">{detected.map(row)}</ul>
            ) : null}
            {others.length ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="-ml-2 h-7 px-2 text-base text-muted-foreground"
                  onClick={() => setShowAll((open) => !open)}
                >
                  {showAll
                    ? "Hide the other columns"
                    : `Show ${others.length} other column${others.length === 1 ? "" : "s"}`}
                </Button>
                {showAll ? (
                  <ul className="max-h-80 divide-y divide-border overflow-auto">
                    {others.map(row)}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>
        )
      ) : null}
      {!canManage && policy !== null ? (
        <p className="text-muted-foreground">An organisation admin can change these choices.</p>
      ) : null}
      {error ? <ErrorNotice message={error} /> : null}
    </section>
  );
}
