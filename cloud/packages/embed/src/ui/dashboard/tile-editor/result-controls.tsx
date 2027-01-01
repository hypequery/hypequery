"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import {
  RiAddLine as Add,
  RiCloseLine as Close,
  RiGroupLine as SegmentIcon,
} from "@remixicon/react";
import { Button, IconButton } from "../../button";
import { Checkbox } from "../../checkbox";
import { Input } from "../../input";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { cn } from "../../utils";
import type { AnalysisTile } from "../lib/document";
import type { CatalogField, DashboardDatasetFields } from "../lib/field-catalog";
import { FieldChip } from "./field-chip";
import { FieldAdder } from "./field-picker";
import type { FieldGroup } from "./field-options";
import { NumberOption, OptionRow, SelectOption, TextOption } from "./option-controls";
import {
  HAVING_OPERATORS,
  MAX_OTHER,
  MAX_OTHER_LABEL,
  MAX_SHOWN,
  havingBlocked,
  newHaving,
  newTopPerGroup,
  newTopValues,
  otherBlocked,
  otherDimensions,
  parseNumbers,
  parseTimezone,
  plainTopAllowed,
  rankFields,
  topPerGroupBlocked,
  topPerGroupOf,
  topValuesBlocked,
  topValuesOf,
  withOperator,
  withTopPerGroup,
  withTopValues,
  type HavingOperator,
  type TopPerGroup,
  type TopValues,
} from "./result-draft";
import {
  MAX_LIMIT,
  limitGroups,
  measureColumns,
  plainMeasures,
  type Having,
  type TileDraft,
} from "./tile-draft";

/**
 * The tile editor's controls for what the query keeps of its result:
 * Top N values ("top 5 plans by revenue, the rest as Other"), Top N per group
 * ("top 3 countries per month"), conditions on measure results ("more than
 * 100 accounts"), segments, and with a grain the time field, empty periods
 * and timezone. Each writes the query chat writes for the same ask.
 */

type TileQuery = AnalysisTile["query"];
type Label = (name: string) => string;

const unique = (names: readonly string[]) => [...new Set(names)];
const optionsOf = (names: readonly string[], label: Label) =>
  unique(names).map((name) => ({ value: name, label: label(name) }));

const Word = ({ children }: { children: ReactNode }) => (
  <span className="text-base text-muted-foreground">{children}</span>
);

/** One clause of the sentence, boxed like a chip, with × to take it away. */
function Clause({
  label,
  waiting,
  onRemove,
  children,
}: {
  /** What it is, e.g. "Top values", as its group's name and its × tooltip. */
  label: string;
  /** Why the query doesn't hold it yet; it shows dashed. */
  waiting?: string | null;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <span
      role="group"
      aria-label={label}
      title={waiting ?? undefined}
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-md border border-border bg-card py-0.5 pl-2 pr-0.5 text-base",
        waiting && "border-dashed",
      )}
    >
      {children}
      {waiting ? <span className="text-xs text-muted-foreground">{waiting}</span> : null}
      <IconButton
        type="button"
        variant="ghost"
        tooltip={`Remove ${label.toLowerCase()}`}
        className="size-6 shrink-0 text-muted-foreground [&_svg]:size-3.5"
        onClick={onRemove}
      >
        <Close aria-hidden />
      </IconButton>
    </span>
  );
}

/** A checkbox that says why, on hover, when it can't change. */
function Check({
  label,
  checked,
  disabledReason,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabledReason?: string | null;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <span
      className="inline-flex items-center gap-1.5 text-base"
      title={disabledReason ?? undefined}
    >
      <Checkbox
        id={id}
        checked={checked}
        disabled={Boolean(disabledReason)}
        onChange={(event) => onChange(event.target.checked)}
      />
      <label htmlFor={id} className={cn(disabledReason && "text-muted-foreground")}>
        {label}
      </label>
    </span>
  );
}

type Choice = {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly reason: string | null;
  readonly add: () => void;
};

/** "+ Name": a short menu of choices, each saying what it does or why it can't apply. */
function ChoiceAdder({
  noun,
  label,
  choices,
}: {
  noun: string;
  label: string;
  choices: readonly Choice[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={label}
          className="h-7 gap-1 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
        >
          <Add aria-hidden />
          {noun}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="w-[min(20rem,calc(100vw-2rem))] rounded-lg p-1.5"
      >
        <div role="menu" aria-label={noun} className="space-y-0.5">
          {choices.map((choice) => (
            <button
              key={choice.key}
              type="button"
              role="menuitem"
              disabled={Boolean(choice.reason)}
              title={choice.reason ?? undefined}
              className="block w-full rounded-[5px] px-2 py-1.5 text-left outline-none hover:bg-accent-soft focus-visible:bg-accent-soft disabled:cursor-default disabled:hover:bg-transparent"
              onClick={() => {
                setOpen(false);
                choice.add();
              }}
            >
              <span
                className={cn(
                  "block text-base",
                  choice.reason ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {choice.label}
              </span>
              <span className="block text-base text-muted-foreground">
                {choice.reason ?? choice.description}
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

type TopProps = {
  readonly draft: TileDraft;
  readonly fields: DashboardDatasetFields | undefined;
  /** The query the draft saves as, which says whether Top N holds yet. */
  readonly query: TileQuery;
  readonly labelOf: Label;
  readonly onChange: (patch: Partial<TileDraft>) => void;
};

/**
 * "keep [Top 5 Plan by Revenue ☐ the rest as Other]" and "keep [Top 3 per
 * Month by Accounts]", and "+ Top N" to add either while the tile can take it.
 */
export function TopControls(props: TopProps) {
  const { draft, fields, onChange } = props;
  const values = topValuesOf(draft);
  const perGroup = topPerGroupOf(draft);
  // The grain's own name reads better than "Period": "per Month".
  const grain = draft.by ? `${draft.by.charAt(0).toUpperCase()}${draft.by.slice(1)}` : null;
  const labelOf = (name: string) => (name === "period" && grain ? grain : props.labelOf(name));
  const choices: Choice[] = [
    ...(values
      ? []
      : [
          {
            key: "values",
            label: "Top values",
            description:
              "A group's top values by a measure, e.g. top 5 plans by revenue; the rest can show as Other.",
            reason: topValuesBlocked(draft, fields),
            add: () => onChange(withTopValues(draft, newTopValues(draft, fields))),
          },
        ]),
    ...(perGroup
      ? []
      : [
          {
            key: "per-group",
            label: "Top per group",
            description: "The first rows of each group, e.g. top 3 countries per month.",
            reason: topPerGroupBlocked(draft),
            add: () => onChange(withTopPerGroup(draft, newTopPerGroup(draft))),
          },
        ]),
  ];
  return (
    <>
      {values ? <TopValuesClause {...props} labelOf={labelOf} values={values} /> : null}
      {perGroup ? <TopPerGroupClause {...props} labelOf={labelOf} top={perGroup} /> : null}
      {choices.length ? <ChoiceAdder noun="Top N" label="Add top N" choices={choices} /> : null}
    </>
  );
}

function TopValuesClause({
  draft,
  fields,
  query,
  labelOf,
  onChange,
  values,
}: TopProps & { readonly values: TopValues }) {
  const set = (next: TopValues) => onChange(withTopValues(draft, next));
  const blocked = otherBlocked(draft, fields);
  const dimensions =
    values.other && !values.shown
      ? unique([...otherDimensions(draft, fields), values.dimension])
      : [values.dimension];
  // Other ranks by a dataset measure; a sort may use any value column.
  // A chart's own count ranks by its first measure, and names the rest itself.
  const measures = values.shown
    ? [values.measure]
    : values.other
      ? [...plainMeasures(draft), values.measure]
      : [...measureColumns(draft), values.measure];
  const waiting = values.other && !query.other ? "Not saved: its group is no longer picked." : null;
  return (
    <Clause
      label="Top values"
      waiting={waiting}
      onRemove={() => onChange(withTopValues(draft, null))}
    >
      <Word>Top</Word>
      <NumberOption
        label="How many values"
        value={values.n}
        placeholder="5"
        min={1}
        max={values.shown ? MAX_SHOWN : values.other ? MAX_OTHER : MAX_LIMIT}
        integer
        onChange={(n) => n && set({ ...values, n })}
      />
      {dimensions.length > 1 ? (
        <SelectOption
          label="Values of"
          autoLabel={null}
          value={values.dimension}
          options={optionsOf(dimensions, labelOf)}
          onChange={(dimension) => dimension && set({ ...values, dimension })}
        />
      ) : (
        <span>{labelOf(values.dimension)}</span>
      )}
      <Word>by</Word>
      <SelectOption
        label="Ranked by"
        autoLabel={null}
        value={values.measure}
        options={optionsOf(measures, labelOf)}
        onChange={(measure) => measure && set({ ...values, measure })}
      />
      <Check
        label="group the rest as Other"
        checked={values.other}
        disabledReason={
          values.other
            ? plainTopAllowed(draft)
              ? null
              : "With a time grain or more than one group, the rest go in Other."
            : blocked
        }
        onChange={(other) => set({ ...values, other })}
      />
      {values.other && !values.shown ? (
        <TextOption
          label="Name for the rest"
          value={values.label}
          placeholder="Other"
          maxLength={MAX_OTHER_LABEL}
          className="w-24"
          onChange={(label) => {
            const next: TopValues = { ...values };
            if (label === undefined) delete (next as { label?: string }).label;
            else (next as { label?: string }).label = label;
            set(next);
          }}
        />
      ) : null}
    </Clause>
  );
}

function TopPerGroupClause({
  draft,
  query,
  labelOf,
  onChange,
  top,
}: TopProps & { readonly top: TopPerGroup }) {
  const set = (next: TopPerGroup) => onChange(withTopPerGroup(draft, next));
  const [group, ...more] = top.by;
  const waiting = query.limitBy
    ? null
    : top.field
      ? "Not saved: its group or sort is no longer picked."
      : "Not saved: pick what ranks each group's rows.";
  return (
    <Clause
      label="Top per group"
      waiting={waiting}
      onRemove={() => onChange(withTopPerGroup(draft, null))}
    >
      <Word>Top</Word>
      <NumberOption
        label="Rows per group"
        value={top.n}
        placeholder="3"
        min={1}
        max={MAX_LIMIT}
        integer
        onChange={(n) => n && set({ ...top, n })}
      />
      <Word>per</Word>
      <SelectOption
        label="Per group"
        autoLabel={null}
        value={group}
        options={optionsOf([...limitGroups(draft), ...top.by], labelOf)}
        onChange={(name) =>
          name && set({ ...top, by: [name], field: top.field === name ? null : top.field })
        }
      />
      {more.length ? <Word>and {more.map(labelOf).join(", ")}</Word> : null}
      <Word>by</Word>
      <SelectOption
        label="Ranked by"
        autoLabel={top.field ? null : "Pick a value"}
        value={top.field ?? undefined}
        options={optionsOf(
          [...rankFields(draft, top.by), ...(top.field ? [top.field] : [])],
          labelOf,
        )}
        onChange={(field) => field && set({ ...top, field })}
      />
      <SelectOption
        label="Rank order"
        autoLabel={null}
        value={top.direction}
        options={[
          { value: "desc", label: "highest first" },
          { value: "asc", label: "lowest first" },
        ]}
        onChange={(direction) => direction && set({ ...top, direction })}
      />
    </Clause>
  );
}

/** Numbers typed as a list, "1, 2, 3", committed once every one reads as a number. */
function NumbersOption({
  label,
  value,
  onChange,
}: {
  label: string;
  value: readonly number[];
  onChange: (value: number[]) => void;
}) {
  const [text, setText] = useState(value.join(", "));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (parseNumbers(text)?.join() !== value.join()) setText(value.join(", "));
  }
  return (
    <Input
      aria-label={label}
      className="h-7 w-32 px-2 text-base"
      placeholder="1, 2, 3"
      value={text}
      aria-invalid={parseNumbers(text) === null || undefined}
      onChange={(event) => {
        setText(event.target.value);
        const parsed = parseNumbers(event.target.value);
        if (parsed) onChange(parsed);
      }}
    />
  );
}

/**
 * "only [rows where Accounts is more than 100] [+ Condition]": conditions on
 * a measure's or a calculation's result, after grouping (`having`).
 */
export function HavingControls({
  draft,
  labelOf,
  onHaving,
}: {
  readonly draft: TileDraft;
  readonly labelOf: Label;
  readonly onHaving: (having: Having[]) => void;
}) {
  const columns = measureColumns(draft);
  const change = (index: number, next: Having) =>
    onHaving(draft.having.map((condition, at) => (at === index ? next : condition)));
  const blocked = havingBlocked(draft);
  return (
    <>
      {draft.having.map((condition, index) => {
        const value = condition.value;
        return (
          <Clause
            key={index}
            label={`Condition on ${labelOf(condition.measure)}`}
            waiting={
              columns.includes(condition.measure)
                ? null
                : "Not saved: reads a measure no longer picked."
            }
            onRemove={() => onHaving(draft.having.filter((_, at) => at !== index))}
          >
            <Word>{index === 0 ? "results where" : "and"}</Word>
            <SelectOption
              label="Value of"
              autoLabel={null}
              value={condition.measure}
              options={optionsOf([...columns, condition.measure], labelOf)}
              onChange={(measure) => measure && change(index, { ...condition, measure } as Having)}
            />
            <SelectOption
              label="Comparison"
              autoLabel={null}
              value={condition.operator}
              options={HAVING_OPERATORS}
              onChange={(operator) =>
                operator && change(index, withOperator(condition, operator as HavingOperator))
              }
            />
            {Array.isArray(value) && condition.operator === "between" ? (
              <>
                <NumberOption
                  label="From"
                  value={value[0]}
                  placeholder="0"
                  onChange={(from) =>
                    from !== undefined &&
                    change(index, { ...condition, value: [from, value[1]!] } as Having)
                  }
                />
                <Word>and</Word>
                <NumberOption
                  label="To"
                  value={value[1]}
                  placeholder="0"
                  onChange={(to) =>
                    to !== undefined &&
                    change(index, { ...condition, value: [value[0]!, to] } as Having)
                  }
                />
              </>
            ) : Array.isArray(value) ? (
              <NumbersOption
                label="Values"
                value={value}
                onChange={(values) => change(index, { ...condition, value: values } as Having)}
              />
            ) : (
              <NumberOption
                label="Value"
                value={value}
                placeholder="0"
                onChange={(next) =>
                  next !== undefined && change(index, { ...condition, value: next } as Having)
                }
              />
            )}
          </Clause>
        );
      })}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label="Add condition"
        title={blocked ?? undefined}
        disabled={Boolean(blocked)}
        className="h-7 gap-1 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
        onClick={() => {
          const next = newHaving(draft);
          if (next) onHaving([...draft.having, next]);
        }}
      >
        <Add aria-hidden />
        Condition
      </Button>
    </>
  );
}

/** The tile's segments as chips, and "+ Segment" for the dataset's others. */
export function SegmentPicker({
  segments,
  picked,
  missing,
  onSegments,
}: {
  /** The dataset's segments, from the catalog. */
  readonly segments: readonly CatalogField[];
  readonly picked: readonly string[];
  /** Names the catalog lacks: a segment Published no longer declares. */
  readonly missing: readonly string[];
  readonly onSegments: (segments: string[]) => void;
}) {
  const groups: FieldGroup[] = [
    {
      heading: null,
      options: segments.map((segment) => ({
        name: segment.name,
        label: segment.label,
        ...(segment.description ? { description: segment.description } : {}),
        icon: SegmentIcon,
        kind: "Segment",
      })),
    },
  ];
  const labelOf = (name: string) =>
    segments.find((segment) => segment.name === name)?.label ?? name;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {picked.map((name) => (
        <FieldChip
          key={name}
          label={missing.includes(name) ? name : labelOf(name)}
          title={name}
          missing={missing.includes(name)}
          onRemove={() => onSegments(picked.filter((item) => item !== name))}
        />
      ))}
      <FieldAdder
        noun="Segment"
        groups={groups}
        hidden={new Set(picked)}
        disabledReason={
          !segments.length
            ? "This dataset has no segments."
            : picked.length >= 10
              ? "A tile takes at most 10."
              : null
        }
        onPick={(name) => onSegments([...picked, name])}
      />
    </div>
  );
}

/** The zones the runtime knows, for the timezone field's suggestions. */
function knownZones(): string[] {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  try {
    return supported?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

/** What the time options set, for More options' folded summary. */
export function timeSummaries(draft: TileDraft, timeKeys: readonly CatalogField[] | undefined) {
  return [
    draft.timeKey !== null
      ? `By ${timeKeys?.find((key) => key.name === draft.timeKey)?.label ?? draft.timeKey}`
      : null,
    draft.fill && draft.by ? "Empty periods shown" : null,
    draft.timezone,
  ].filter((item): item is string => Boolean(item));
}

/** Whether the time options show: with a grain, or while one of them is set. */
export const showsTimeOptions = (draft: TileDraft) =>
  Boolean(draft.by || draft.timeKey !== null || draft.timezone !== null);

/**
 * With a grain, in More options: which time field buckets the rows (when the
 * dataset has alternates), whether empty periods show, and the timezone.
 */
export function TimeOptions({
  draft,
  timeKeys,
  zone,
  onZone,
  onChange,
}: {
  readonly draft: TileDraft;
  /** The dataset's time axes, the time field first; absent when it has no alternates. */
  readonly timeKeys: readonly CatalogField[] | undefined;
  /** The timezone as typed, which the editor holds so a bad one blocks the save. */
  readonly zone: string;
  readonly onZone: (text: string) => void;
  readonly onChange: (patch: Partial<TileDraft>) => void;
}) {
  const id = useId();
  const zones = useMemo(() => knownZones(), []);
  const zoneError = parseTimezone(zone).error;
  const keys = timeKeys ?? [];
  const [timeField] = keys;
  return (
    <div className="space-y-2 pt-3">
      {keys.length > 1 || draft.timeKey !== null ? (
        <OptionRow label="Time field">
          <SelectOption
            label="Time field"
            // Without the catalog's list, the time field is the unsaid choice.
            autoLabel={timeField ? null : "The time field"}
            value={draft.timeKey ?? timeField?.name}
            options={[
              ...keys.map((key) => ({ value: key.name, label: key.label })),
              ...(draft.timeKey !== null && !keys.some((key) => key.name === draft.timeKey)
                ? [{ value: draft.timeKey, label: draft.timeKey }]
                : []),
            ]}
            // The time field is the default, which chat leaves unsaid.
            onChange={(key) => onChange({ timeKey: !key || key === timeField?.name ? null : key })}
          />
        </OptionRow>
      ) : null}
      {draft.by ? (
        <OptionRow label="Empty periods">
          <Check
            label="Show every period, empty ones included"
            checked={draft.fill === true}
            onChange={(fill) => onChange({ fill: fill ? true : null })}
          />
          {draft.fill ? (
            <span className="text-xs text-muted-foreground">
              Needs a date range: the dashboard&apos;s, or a date filter on the tile.
            </span>
          ) : null}
        </OptionRow>
      ) : null}
      <OptionRow label="Timezone" htmlFor={`${id}-zone`}>
        <Input
          id={`${id}-zone`}
          list={`${id}-zones`}
          placeholder="UTC"
          className="h-7 w-48 px-2 text-base"
          value={zone}
          aria-invalid={zoneError ? true : undefined}
          aria-describedby={zoneError ? `${id}-zone-error` : undefined}
          onChange={(event) => onZone(event.target.value)}
        />
        <datalist id={`${id}-zones`}>
          {zones.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </OptionRow>
      {zoneError ? (
        <p id={`${id}-zone-error`} className="text-xs text-destructive">
          {zoneError}
        </p>
      ) : null}
    </div>
  );
}
