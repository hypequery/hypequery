"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InfoTip } from "@/components/ui/info-tip";
import { RadioCard } from "@/components/ui/radio-card";
import { RadioGroup } from "@/components/ui/radio-group";
import {
  DEFAULT_SAMPLE_POLICY,
  sendColumnSamples,
  type SamplePolicy,
} from "@hypequery/onboard-engine/sample-policy";
import { ErrorNotice } from "@/components/ui/error-notice";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";

type Column = {
  table: string;
  column: string;
  detected: boolean;
  patterns: string[];
  samples: string[];
  sampled: boolean;
};

const PATH = "/api/clickhouse/sample-policy";

const readSettings = async () => {
  const { policy, canManage } = await requestJson<{
    policy: SamplePolicy | null;
    canManage?: boolean;
  }>(PATH);
  return { policy: policy ?? DEFAULT_SAMPLE_POLICY, canManage: canManage !== false };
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
  const {
    data: settings,
    setData: setSettings,
    error: loadError,
  } = useLoaded(readSettings, { fallback: "Could not load these settings." });
  const [columns, setColumns] = useState<Column[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Saving a choice and checking the columns share one lock.
  const action = useAsyncAction({ fallback: "Could not save." });
  const error = action.error ?? loadError;
  const policy = settings?.policy ?? null;
  const canManage = settings?.canManage ?? false;

  /** Saves at once; the choice shows straight away and rolls back if the save fails. */
  const save = (next: SamplePolicy) =>
    action.run(async () => {
      setSettings({ canManage, policy: next });
      try {
        const saved = await requestJson<{ policy: SamplePolicy }>(PATH, withJson("PATCH", next));
        setSettings({ canManage, policy: saved.policy });
      } catch (failure) {
        setSettings(settings);
        throw failure;
      }
    });

  const check = () =>
    action.run(async () => {
      const found = await requestJson<{ columns: Column[] }>(
        PATH,
        { method: "POST" },
        { fallback: "Could not check the columns." },
      );
      setColumns(found.columns);
    });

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
  const editable = canManage && policy !== null && !action.running;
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
      <div className="flex items-center gap-1.5">
        <h4 id="sample-values-heading" className="text-lg font-semibold text-foreground">
          Example values
        </h4>
        <InfoTip about="example values">
          When the assistant drafts and checks your data model, it reads a few example values per
          column (like &ldquo;EMEA&rdquo; or &ldquo;pro&rdquo;) to name and describe fields well.
          Choose which columns it may read them from. This applies while it sets up and edits the
          model; when it answers a question, it reads the rows its query returns.
        </InfoTip>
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
            disabled={!connected || action.running}
          >
            See which columns are held back
          </Button>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5">
              <p className="font-medium text-foreground">
                {detected.length
                  ? `${detected.length} column${detected.length === 1 ? "" : "s"} look${detected.length === 1 ? "s" : ""} personal`
                  : "No column looks personal"}
              </p>
              <InfoTip about="personal columns">
                Detection reads column names and a sample of values, including JSON; it can&apos;t
                check every row.
              </InfoTip>
            </div>
            <p className="text-muted-foreground">
              Tick a column to let the assistant read its examples.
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
