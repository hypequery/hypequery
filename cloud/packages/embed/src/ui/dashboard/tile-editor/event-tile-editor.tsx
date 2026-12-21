"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  RiAddLine as Add,
  RiArrowDownLine as Down,
  RiArrowUpLine as Up,
  RiCloseLine as Close,
} from "@remixicon/react";
import { Button, IconButton } from "../../button";
import { ChartSkeleton } from "../../charts/skeleton";
import { EventAnalysisView } from "../../charts/event-analysis";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../dialog";
import { ErrorNotice } from "../../error-notice";
import { useEventAnalysisData } from "../../event-answer-card";
import { Input } from "../../input";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { QueryError } from "../../query-error";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { cn } from "../../utils";
import { valueLoader } from "../filters/value-loader";
import { ValueList } from "../filters/value-list";
import type { ValueLoader } from "../filters/types";
import type { EventOperation, EventTile } from "../lib/event-tile";
import {
  DEFAULT_BREAKDOWN_LIMIT,
  EVENT_RANGES,
  MAX_BREAKDOWN,
  MAX_BREAKDOWN_LIMIT,
  MAX_PERIODS,
  MAX_STEPS,
  MIN_STEPS,
  WINDOW_UNITS,
  breakdownOptions,
  emptyEventDraft,
  eventDraftOf,
  eventTileOf,
  stepField,
  suggestedEventTitle,
  withStepValues,
  type CohortGrain,
  type EventKind,
  type EventStepDraft,
  type EventTileDraft,
  type WindowUnit,
} from "../lib/event-tile-draft";
import type { DashboardDatasetFields, EventDatasetModel } from "../lib/field-catalog";
import type { DashboardDatasetFilters, DashboardFilterOption } from "../lib/filter-catalog";
import type { FilterScalar } from "../lib/filters";
import { FILTER_VALUE_LIMIT } from "../lib/tile-query";
import { useDashboardSource } from "../source";
import { FieldChip, SentenceRow } from "./field-chip";
import { dimensionOptions } from "./field-options";
import { FieldAdder } from "./field-picker";

/**
 * Builds or changes a funnel or retention tile directly, as the
 * measure editor does a chart: pick the event dataset, the steps (or
 * retention's starting and returning events) from its event values, the
 * conversion window or periods, the range and a breakdown, with a live
 * preview. It saves the same event tile chat's "Add to dashboard" pins.
 */

const KIND_LABELS: Record<EventKind, string> = { funnel: "Funnel", retention: "Retention" };
const GRAINS: readonly CohortGrain[] = ["day", "week", "month"];
const NONE = "none";
const PREVIEW_DELAY_MS = 400;
/** What the preview hook holds while there is nothing to run; it never runs. */
const IDLE = {
  kind: "funnel",
  steps: [],
  window: "1 day",
  filters: [],
} as unknown as EventOperation;

const valueText = (values: readonly FilterScalar[]) => values.map(String).join(", ");

/** Words for a kept condition: `plan = pro`, as "How it's calculated" reads it. */
function conditionWords(condition: Record<string, unknown>): string {
  const left = (condition.left as { name?: unknown } | undefined)?.name;
  const right = (condition.right as { value?: unknown } | undefined)?.value;
  const operator = String(condition.operator ?? condition.kind ?? "condition");
  if (typeof left !== "string") return operator;
  const value =
    right === undefined ? "" : typeof right === "object" ? JSON.stringify(right) : String(right);
  return `${left} ${operator === "eq" ? "=" : operator} ${value}`.trim();
}

/** The value as it settles: what the preview runs, so typing a window doesn't run each keystroke. */
function useSettled<T>(value: T, key: string, delay: number): T {
  const [settled, setSettled] = useState({ key, value });
  useEffect(() => {
    if (settled.key === key) return;
    const timer = setTimeout(() => setSettled({ key, value }), delay);
    return () => clearTimeout(timer);
  }, [key, value, delay, settled.key]);
  return settled.value;
}

/** A few choices in one row, all in view: kind, order, grain. */
function Segmented<T extends string>({
  label,
  value,
  choices,
  onPick,
}: {
  label: string;
  value: T;
  choices: readonly { readonly value: T; readonly label: string }[];
  onPick: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-border p-0.5"
    >
      {choices.map((choice) => {
        const on = choice.value === value;
        return (
          <Button
            key={choice.value}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={on}
            className={cn(
              "h-6 rounded px-2 text-base font-normal text-muted-foreground",
              on && "bg-accent-soft font-medium text-foreground",
            )}
            onClick={() => onPick(choice.value)}
          >
            {choice.label}
          </Button>
        );
      })}
    </div>
  );
}

/** A small select for one setting, e.g. the window's unit or the range. */
function SmallSelect({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: string;
  options: readonly { readonly value: string; readonly label: string }[];
  onPick: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onPick}>
      <SelectTrigger aria-label={label} className="h-7 w-auto gap-1.5 px-2 text-base">
        <SelectValue>{options.find((option) => option.value === value)?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="text-base">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A whole number typed in a small box; anything else shows as the draft's problem. */
function NumberBox({
  label,
  value,
  placeholder,
  max,
  onValue,
}: {
  label: string;
  value: number | null;
  placeholder?: string;
  max: number;
  onValue: (value: number | null) => void;
}) {
  return (
    <Input
      aria-label={label}
      inputMode="numeric"
      type="number"
      min={1}
      max={max}
      className="h-7 w-16 px-2 text-base"
      placeholder={placeholder}
      value={value === null || Number.isNaN(value) ? "" : String(value)}
      onChange={(event) =>
        onValue(event.target.value.trim() === "" ? null : Number(event.target.value))
      }
    />
  );
}

/** The value picker of one step: its field's values, as a dashboard filter's value list reads them. */
function StepValues({
  label,
  step,
  option,
  loadValues,
  onValues,
}: {
  label: string;
  step: EventStepDraft;
  option: DashboardFilterOption;
  loadValues: ValueLoader;
  onValues: (values: readonly FilterScalar[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${label}: ${step.values.length ? valueText(step.values) : "pick an event"}`}
          className={cn(
            "h-7 max-w-full justify-start px-2 text-base font-normal",
            !step.values.length && "text-muted-foreground",
          )}
        >
          <span className="truncate">
            {step.values.length ? valueText(step.values) : `Pick ${option.label}`}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[300px] rounded-lg p-0"
        aria-label={`${label} values`}
      >
        {open ? (
          <ValueList
            option={option}
            chip={{
              filter: option.name,
              operator: step.values.length > 1 ? "in" : "eq",
              values: step.values,
            }}
            loadValues={loadValues}
            onToggle={(value) =>
              onValues(
                step.values.includes(value as FilterScalar)
                  ? step.values.filter((item) => item !== value)
                  : [...step.values, value as FilterScalar],
              )
            }
            onDone={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Conditions a saved tile holds that the editor shows only as words, each removable. */
function KeptConditions({
  conditions,
  noun,
  onRemove,
}: {
  conditions: readonly Record<string, unknown>[];
  noun: string;
  onRemove: (index: number) => void;
}) {
  return conditions.map((condition, index) => (
    <FieldChip
      // Conditions have no id; their place is stable while shown.
      key={`${index}-${conditionWords(condition)}`}
      label={`${noun} ${conditionWords(condition)}`}
      onRemove={() => onRemove(index)}
    />
  ));
}

/** The preview: the operation run as the viewer, drawn as the tile will be. */
function EventPreview({
  dataset,
  operation,
  title,
  problem,
}: {
  dataset: string;
  operation: EventOperation | null;
  title: string;
  problem: string | null;
}) {
  const { runEventTile } = useDashboardSource();
  const key = JSON.stringify([dataset, operation]);
  const settled = useSettled(operation, key, PREVIEW_DELAY_MS);
  const current = settled && JSON.stringify([dataset, settled]) === key ? settled : null;
  const { rows, error, requestId, loading, retry } = useEventAnalysisData(
    runEventTile
      ? {
          runEventOperation: (name, run, signal) =>
            runEventTile(
              null,
              { id: "preview", title: title || "Preview", dataset: name, operation: run },
              signal,
            ),
        }
      : {},
    dataset,
    current ?? IDLE,
    { enabled: Boolean(current) },
  );
  return (
    <section aria-label="Preview" className="rounded-xl border border-border bg-card px-3.5 py-3">
      <h3 className="truncate text-lg font-semibold text-foreground">{title || "Preview"}</h3>
      <div className="pt-2">
        {problem ? (
          <p className="py-16 text-center text-base text-muted-foreground">{problem}</p>
        ) : !runEventTile ? (
          <p className="py-16 text-center text-base text-muted-foreground">
            Funnels and retention can&apos;t run here.
          </p>
        ) : !current || loading ? (
          <ChartSkeleton type={operation?.kind === "retention" ? "heatmap" : "funnel"} />
        ) : error || !rows ? (
          <QueryError message={error} requestId={requestId} onRetry={retry} height={300} />
        ) : rows.length === 0 ? (
          <p className="py-16 text-center text-base text-muted-foreground">No rows matched.</p>
        ) : (
          <EventAnalysisView operation={current} rows={rows} title={title} height={300} />
        )}
      </div>
    </section>
  );
}

/** The fallback value option for a field no declared filter covers: values typed by hand. */
const typedOption = (field: string, label: string): DashboardFilterOption => ({
  name: field,
  label,
  operators: ["eq", "in"],
  type: "string",
  field,
});

function EventTileForm({
  datasets,
  filterCatalog,
  initialKind,
  initial,
  onSave,
  onCancel,
  onDirty,
  id,
}: {
  datasets: readonly (DashboardDatasetFields & { readonly events: EventDatasetModel })[];
  filterCatalog: readonly DashboardDatasetFilters[];
  initialKind: EventKind;
  initial?: EventTile;
  onSave: (tile: Omit<EventTile, "id">) => void | Promise<unknown>;
  /** Cancel outside a dialog; inside one, Cancel closes the dialog. */
  onCancel?: () => void;
  /** Whether the tile differs from the one it opened with, e.g. to ask before leaving a page. */
  onDirty?: (dirty: boolean) => void;
  /** The form's id, so a button outside it can save it (`form=`). */
  id?: string;
}) {
  const [draft, setDraft] = useState<EventTileDraft>(() => {
    const entry = datasets.find((item) => item.dataset === initial?.dataset) ?? datasets[0]!;
    return initial
      ? eventDraftOf(initial, entry.events)
      : emptyEventDraft(initialKind, entry.dataset, entry.events);
  });
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const entry = datasets.find((item) => item.dataset === draft.dataset);
  const model = entry?.events;
  const built = model ? eventTileOf(draft, model, initial) : { problem: "Pick an event dataset." };
  const problem = "problem" in built ? built.problem : null;
  // The draft as it opened, to tell a host when it has changed.
  const [opened] = useState(() => JSON.stringify(draft));
  const dirty = JSON.stringify(draft) !== opened;
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  const { answers } = useDashboardSource();
  const filters = filterCatalog.find((item) => item.dataset === draft.dataset);
  const shared = useMemo(
    () =>
      valueLoader(answers, filters ? [filters] : [], { filters: [], dateRange: null }, new Date()),
    [answers, filters],
  );
  const labelOf = (name: string) =>
    entry?.dimensions.find((dimension) => dimension.name === name)?.label ?? name;
  /** A step field's value option: the declared filter over it, or one that takes typed values. */
  const optionOf = (field: string) =>
    filters?.filters.find(
      (option) =>
        option.field === field && option.operators.some((op) => op === "eq" || op === "in"),
    ) ?? typedOption(field, labelOf(field));
  /** Lists a step field's values: the shared loader for a declared filter, else a plain query. */
  const loaderOf =
    (option: DashboardFilterOption): ValueLoader =>
    (name, signal, search) => {
      const listed = filters?.filters.some((item) => item.name === option.name);
      if (listed) return shared(name, signal, search);
      if (search || !option.field) return null;
      const field = option.field;
      return Promise.resolve(
        answers.runQuery(
          draft.dataset,
          {
            dimensions: [field],
            orderBy: [{ field, direction: "asc" }],
            limit: FILTER_VALUE_LIMIT,
          },
          signal,
        ),
      ).then((result) =>
        ("rows" in result ? result.rows : result).map((row) => ({
          value: (row[field] ?? null) as FilterScalar,
          count: null,
        })),
      );
    };

  const setStep = (index: number, patch: Partial<EventStepDraft>) =>
    setDraft((current) => ({
      ...current,
      steps: current.steps.map((step, at) => (at === index ? { ...step, ...patch } : step)),
    }));
  const moveStep = (index: number, by: -1 | 1) =>
    setDraft((current) => {
      const steps = [...current.steps];
      const [step] = steps.splice(index, 1);
      steps.splice(index + by, 0, step!);
      return { ...current, steps };
    });

  const breakdownGroups = dimensionOptions(
    (entry?.dimensions ?? []).filter((dimension) =>
      model ? breakdownOptions(draft.kind, model).includes(dimension.name) : false,
    ),
  );
  const ranges = [
    ...(draft.range !== null && !EVENT_RANGES.includes(draft.range as never) ? [draft.range] : []),
    ...EVENT_RANGES,
  ].map((value) => ({ value, label: value.replace(/^last/, "Last") }));
  const keptRange = draft.keptRange?.length ? draft.keptRange : null;
  const rangeOptions = [
    ...(keptRange
      ? [{ value: "kept", label: `As saved: ${keptRange.map(conditionWords).join(" and ")}` }]
      : []),
    ...ranges,
  ];

  const stepRow = (index: number, word: string, label: string, removable: boolean): ReactNode => {
    const step = draft.steps[index]!;
    const option = optionOf(step.field);
    return (
      <SentenceRow key={index} word={word} label={label}>
        <StepValues
          label={label}
          step={step}
          option={option}
          loadValues={loaderOf(option)}
          onValues={(values) => setDraft((current) => withStepValues(current, index, values))}
        />
        <KeptConditions
          conditions={step.kept}
          noun="and"
          onRemove={(at) => setStep(index, { kept: step.kept.filter((_, i) => i !== at) })}
        />
        {draft.kind === "funnel" ? (
          <span className="ml-auto inline-flex">
            <IconButton
              type="button"
              variant="ghost"
              tooltip={`Move ${label} up`}
              aria-label={`Move ${label} up`}
              disabled={index === 0}
              className="size-6 text-muted-foreground [&_svg]:size-3.5"
              onClick={() => moveStep(index, -1)}
            >
              <Up aria-hidden />
            </IconButton>
            <IconButton
              type="button"
              variant="ghost"
              tooltip={`Move ${label} down`}
              aria-label={`Move ${label} down`}
              disabled={index === draft.steps.length - 1}
              className="size-6 text-muted-foreground [&_svg]:size-3.5"
              onClick={() => moveStep(index, 1)}
            >
              <Down aria-hidden />
            </IconButton>
            <IconButton
              type="button"
              variant="ghost"
              tooltip={`Remove ${label}`}
              aria-label={`Remove ${label}`}
              disabled={!removable}
              className="size-6 text-muted-foreground [&_svg]:size-3.5"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  steps: current.steps.filter((_, at) => at !== index),
                }))
              }
            >
              <Close aria-hidden />
            </IconButton>
          </span>
        ) : null}
      </SentenceRow>
    );
  };

  return (
    <form
      id={id}
      aria-label={initial ? "Edit event tile" : "Add event tile"}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      // Enter in a field confirms that field, not the tile: only the save button saves.
      onKeyDown={(event) => {
        const target = event.target;
        if (
          event.key === "Enter" &&
          target instanceof HTMLInputElement &&
          event.currentTarget.contains(target) &&
          !["submit", "button", "checkbox", "radio"].includes(target.type)
        ) {
          event.preventDefault();
          target.blur();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if ("problem" in built || submitting.current) return;
        submitting.current = true;
        setSaving(true);
        setSaveError(null);
        const failed = () => setSaveError("The tile didn't save. Try again.");
        void Promise.resolve()
          .then(() => onSave(built.tile))
          .then((saved) => {
            if (saved === false) failed();
          }, failed)
          .finally(() => {
            submitting.current = false;
            setSaving(false);
          });
      }}
    >
      <div className="grid min-h-0 min-w-0 flex-1 gap-5 overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:overflow-hidden">
        <div className="min-h-0 min-w-0 space-y-3 md:overflow-y-auto md:pr-2">
          <Input
            aria-label="Title"
            className="-mx-2 h-9 w-[calc(100%+1rem)] border-transparent bg-transparent px-2 text-lg font-medium hover:border-border"
            maxLength={120}
            placeholder={suggestedEventTitle(draft)}
            value={draft.title}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          <div className="space-y-2">
            <SentenceRow word="A" label="Analysis">
              <Segmented
                label="Analysis"
                value={draft.kind}
                choices={(["funnel", "retention"] as const).map((value) => ({
                  value,
                  label: KIND_LABELS[value],
                }))}
                // Steps carry over: retention takes the first two as its starting and returning events.
                onPick={(kind) =>
                  setDraft((current) => ({
                    ...current,
                    kind,
                    steps: kind === "retention" ? current.steps.slice(0, 2) : current.steps,
                    breakdown: model
                      ? current.breakdown.filter((name) =>
                          breakdownOptions(kind, model).includes(name),
                        )
                      : [],
                  }))
                }
              />
            </SentenceRow>
            {datasets.length > 1 || !entry ? (
              <SentenceRow word="of" label="Dataset">
                <SmallSelect
                  label="Dataset"
                  value={entry ? draft.dataset : ""}
                  options={datasets.map((item) => ({ value: item.dataset, label: item.label }))}
                  // Steps are values of one dataset's events: another dataset starts them afresh.
                  onPick={(dataset) => {
                    const next = datasets.find((item) => item.dataset === dataset)!;
                    setDraft({
                      ...emptyEventDraft(draft.kind, dataset, next.events),
                      title: draft.title,
                    });
                  }}
                />
              </SentenceRow>
            ) : null}
            {draft.kind === "funnel" ? (
              <>
                {draft.steps.map((_, index) =>
                  stepRow(
                    index,
                    index === 0 ? "from" : "then",
                    `Step ${index + 1}`,
                    draft.steps.length > MIN_STEPS,
                  ),
                )}
                <SentenceRow word="" label="Steps">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-base text-muted-foreground"
                    disabled={draft.steps.length >= MAX_STEPS || !model}
                    title={
                      draft.steps.length >= MAX_STEPS
                        ? `A funnel takes at most ${MAX_STEPS} steps.`
                        : undefined
                    }
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        steps: [
                          ...current.steps,
                          { name: "", field: stepField(model!), values: [], kept: [] },
                        ],
                      }))
                    }
                  >
                    <Add aria-hidden />
                    Step
                  </Button>
                </SentenceRow>
                <SentenceRow word="within" label="Conversion window">
                  <NumberBox
                    label="Window"
                    value={draft.window.amount}
                    max={365}
                    onValue={(amount) =>
                      setDraft({
                        ...draft,
                        window: { ...draft.window, amount: amount ?? Number.NaN },
                      })
                    }
                  />
                  <SmallSelect
                    label="Window unit"
                    value={draft.window.unit}
                    options={(WINDOW_UNITS.includes(draft.window.unit)
                      ? WINDOW_UNITS
                      : [draft.window.unit, ...WINDOW_UNITS]
                    ).map((unit) => ({ value: unit, label: `${unit}s` }))}
                    onPick={(unit) =>
                      setDraft({ ...draft, window: { ...draft.window, unit: unit as WindowUnit } })
                    }
                  />
                  <Segmented
                    label="Step order"
                    value={draft.order === "any" ? "any" : "strict"}
                    choices={[
                      { value: "strict", label: "In order" },
                      { value: "any", label: "Any order" },
                    ]}
                    onPick={(order) =>
                      setDraft({
                        ...draft,
                        order: order === "any" ? "any" : draft.order === "strict" ? "strict" : null,
                      })
                    }
                  />
                </SentenceRow>
                <SentenceRow word="trend" label="Trend">
                  <SmallSelect
                    label="Trend by"
                    value={draft.by ?? NONE}
                    options={[
                      { value: NONE, label: "No trend" },
                      ...GRAINS.map((grain) => ({ value: grain, label: `By ${grain}` })),
                    ]}
                    onPick={(by) =>
                      setDraft({ ...draft, by: by === NONE ? null : (by as CohortGrain) })
                    }
                  />
                </SentenceRow>
              </>
            ) : (
              <>
                {stepRow(0, "from", "Starting event", false)}
                {stepRow(1, "back", "Returning event", false)}
                <SentenceRow word="each" label="Periods">
                  <Segmented
                    label="Cohort grain"
                    value={draft.grain}
                    choices={GRAINS.map((grain) => ({
                      value: grain,
                      label: grain[0]!.toUpperCase() + grain.slice(1),
                    }))}
                    onPick={(grain) => setDraft({ ...draft, grain })}
                  />
                  <span className="text-base text-muted-foreground">for</span>
                  <NumberBox
                    label="Periods"
                    value={draft.periods}
                    max={MAX_PERIODS}
                    onValue={(periods) => setDraft({ ...draft, periods: periods ?? Number.NaN })}
                  />
                  <span className="text-base text-muted-foreground">{draft.grain}s</span>
                </SentenceRow>
              </>
            )}
            <SentenceRow word="over" label="Date range">
              <SmallSelect
                label="Date range"
                value={draft.range ?? (keptRange ? "kept" : "")}
                options={rangeOptions}
                onPick={(range) =>
                  setDraft({
                    ...draft,
                    ...(range === "kept" ? { range: null } : { range }),
                  })
                }
              />
            </SentenceRow>
            <SentenceRow word="split" label="Breakdown">
              {draft.breakdown.map((name) => (
                <FieldChip
                  key={name}
                  label={labelOf(name)}
                  title={name}
                  onRemove={() =>
                    setDraft({
                      ...draft,
                      breakdown: draft.breakdown.filter((item) => item !== name),
                    })
                  }
                />
              ))}
              <FieldAdder
                noun="Breakdown"
                groups={breakdownGroups}
                hidden={new Set(draft.breakdown)}
                disabledReason={
                  draft.breakdown.length >= MAX_BREAKDOWN
                    ? `A breakdown takes at most ${MAX_BREAKDOWN} fields.`
                    : null
                }
                onPick={(name) => setDraft({ ...draft, breakdown: [...draft.breakdown, name] })}
              />
              {draft.breakdown.length ? (
                <>
                  <span className="text-base text-muted-foreground">largest</span>
                  <NumberBox
                    label="Breakdown limit"
                    value={draft.breakdownLimit}
                    placeholder={String(DEFAULT_BREAKDOWN_LIMIT)}
                    max={MAX_BREAKDOWN_LIMIT}
                    onValue={(breakdownLimit) => setDraft({ ...draft, breakdownLimit })}
                  />
                </>
              ) : null}
            </SentenceRow>
            {draft.keptFilters.length ? (
              <SentenceRow word="where" label="Kept filters">
                <KeptConditions
                  conditions={draft.keptFilters}
                  noun="Only"
                  onRemove={(at) =>
                    setDraft({
                      ...draft,
                      keptFilters: draft.keptFilters.filter((_, index) => index !== at),
                    })
                  }
                />
              </SentenceRow>
            ) : null}
          </div>
        </div>
        <div className="min-h-0 min-w-0 md:overflow-y-auto">
          <EventPreview
            dataset={draft.dataset}
            operation={"tile" in built ? built.tile.operation : null}
            title={draft.title.trim() || suggestedEventTitle(draft)}
            problem={problem}
          />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : (
          <DialogClose asChild>
            <Button type="button" size="sm" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
        )}
        {saveError ? <ErrorNotice message={saveError} className="mr-auto self-center" /> : null}
        <Button
          type="submit"
          size="sm"
          disabled={Boolean(problem)}
          title={problem ?? undefined}
          loading={saving}
        >
          {initial ? "Save tile" : "Add tile"}
        </Button>
      </div>
    </form>
  );
}

/** The datasets that take event tiles, with their event model. */
export const eventDatasetsOf = (fields: readonly DashboardDatasetFields[]) =>
  fields.filter((entry): entry is DashboardDatasetFields & { readonly events: EventDatasetModel } =>
    Boolean(entry.events),
  );

/**
 * The event tile editor away from a dialog, e.g. on the app's own page for it:
 * the same form, or why there's none (no event dataset, or the tile's is gone).
 */
export function EventTileEditorBody({
  kind = "funnel",
  fields,
  catalog = [],
  initial,
  onSave,
  onCancel,
  onDirty,
  formId,
}: {
  kind?: EventKind;
  fields: readonly DashboardDatasetFields[];
  catalog?: readonly DashboardDatasetFilters[];
  initial?: EventTile;
  onSave: (tile: Omit<EventTile, "id">) => void | Promise<unknown>;
  onCancel: () => void;
  onDirty?: (dirty: boolean) => void;
  formId?: string;
}) {
  const datasets = eventDatasetsOf(fields);
  const missing =
    initial && !datasets.some((entry) => entry.dataset === initial.dataset)
      ? initial.dataset
      : null;
  if (missing)
    return (
      <ErrorNotice
        message={`"${missing}" isn't an event dataset members can query on Published, so this tile can't be changed here.`}
      />
    );
  if (!datasets.length)
    return (
      <p className="text-base text-muted-foreground">
        No dataset on Published declares events, so funnels and retention can&apos;t be built.
      </p>
    );
  return (
    <EventTileForm
      datasets={datasets}
      filterCatalog={catalog}
      initialKind={kind}
      {...(initial ? { initial } : {})}
      onSave={onSave}
      onCancel={onCancel}
      {...(onDirty ? { onDirty } : {})}
      {...(formId ? { id: formId } : {})}
    />
  );
}

export function EventTileEditor({
  open,
  onOpenChange,
  kind = "funnel",
  fields,
  catalog = [],
  initial,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Which analysis a new tile starts as; an edited tile keeps its own. */
  kind?: EventKind;
  fields: readonly DashboardDatasetFields[];
  /** The filters each dataset offers, whose values the step pickers list. */
  catalog?: readonly DashboardDatasetFilters[];
  /** The tile being edited; absent for a new tile. */
  initial?: EventTile;
  /** Resolves false when it didn't save, which keeps the editor open. */
  onSave: (tile: Omit<EventTile, "id">) => void | Promise<unknown>;
}) {
  const datasets = eventDatasetsOf(fields);
  const shownKind = initial?.operation.kind ?? kind;
  const missing =
    initial && !datasets.some((entry) => entry.dataset === initial.dataset)
      ? initial.dataset
      : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(88vh,820px)] max-w-5xl flex-col overflow-hidden p-5 sm:p-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <DialogHeader className="space-y-0.5">
          <DialogTitle className="text-lg">
            {initial ? `Edit ${shownKind}` : `Add ${shownKind}`}
          </DialogTitle>
          {/* For screen readers: the dialog's purpose, not shown. */}
          <DialogDescription className="sr-only">
            Events come from Published. The tile follows each entity through the steps, run as each
            viewer.
          </DialogDescription>
        </DialogHeader>
        {open && missing ? (
          <ErrorNotice
            message={`"${missing}" isn't an event dataset members can query on Published, so this tile can't be changed here.`}
          />
        ) : open && datasets.length ? (
          <EventTileForm
            datasets={datasets}
            filterCatalog={catalog}
            initialKind={kind}
            {...(initial ? { initial } : {})}
            onSave={async (tile) => {
              const saved = await onSave(tile);
              if (saved !== false) onOpenChange(false);
              return saved;
            }}
          />
        ) : open ? (
          <p className="text-base text-muted-foreground">
            No dataset on Published declares events, so funnels and retention can&apos;t be built.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
