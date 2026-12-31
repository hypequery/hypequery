"use client";

import { useState } from "react";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { RequestLogRange } from "@/lib/request-logs/query";
import { parseRequestId } from "@/lib/request-logs/request-id";
import { cn } from "@/lib/utils";
import {
  CACHE_OPTIONS,
  REASON_OPTIONS,
  SOURCE_OPTIONS,
  STATUS_OPTIONS,
  targetValue,
  type FilterOption,
  type RequestLogFilters,
  type RequestLogTargetFilter,
} from "./request-log-filters";

/** One of the toolbar's filter selects: a compact trigger named by `label`. */
function FilterSelect({
  label,
  className,
  value,
  options,
  onChange,
}: {
  label: string;
  /** The trigger's width. */
  className: string;
  value: string;
  options: readonly FilterOption[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        className={cn(
          "h-8 border-border px-2.5 text-base text-muted-foreground shadow-none",
          className,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function targetOptions(target: RequestLogTargetFilter): FilterOption[] {
  return [
    { value: "all", label: "Published and drafts" },
    { value: "published", label: "Published" },
    ...target.drafts.map((draft) => ({
      value: `draft:${draft.id}`,
      label: <span className="font-mono">{draft.name}</span>,
    })),
    ...(target.selected.kind === "draft" && !target.draftFound
      ? [{ value: targetValue(target.selected), label: "Draft not found" }]
      : []),
  ];
}

/** Logs' search box, filters and time range. */
export function RequestLogToolbar({
  filters,
  ranges,
  assistant,
  target,
  onFilter,
  onTarget,
  onRequest,
}: {
  filters: Required<RequestLogFilters>;
  /** The time ranges to pick from, up to how long request logs are kept. */
  ranges: readonly RequestLogRange[];
  /** Assistant turns are listed: the filters only data requests have are left out. */
  assistant: boolean;
  target: RequestLogTargetFilter;
  /** `name` is the address's parameter; "all" or an empty value drops it. */
  onFilter: (name: string, value: string) => void;
  /** `all`, `published` or `draft:<id>`. */
  onTarget: (value: string) => void;
  /** Opens the request whose ID was searched for. */
  onRequest: (requestId: string) => void;
}) {
  const [query, setQuery] = useState(filters.query);
  // Back, forward and links change the search the box shows.
  const [committed, setCommitted] = useState(filters.query);
  if (committed !== filters.query) {
    setCommitted(filters.query);
    setQuery(filters.query);
  }
  return (
    <div className="mt-3 flex flex-col gap-2 px-3 lg:flex-row lg:items-center">
      <form
        className="min-w-0 flex-1 lg:min-w-64 lg:max-w-sm"
        onSubmit={(event) => {
          event.preventDefault();
          // A pasted request ID opens that request, however old within retention.
          const requestId = parseRequestId(query);
          if (requestId) onRequest(requestId);
          else onFilter("q", query.trim());
        }}
      >
        <SearchInput
          aria-label="Search request logs"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search dataset, outcome, or paste a request ID…"
          className="h-8"
        />
      </form>

      <div className="flex min-w-0 flex-wrap items-center gap-2 lg:ml-auto">
        <FilterSelect
          label="Filter by status"
          className="w-32"
          value={filters.status}
          options={STATUS_OPTIONS}
          onChange={(value) => onFilter("status", value)}
        />
        {assistant ? null : (
          <FilterSelect
            label="Filter by cache outcome"
            className="w-36"
            value={filters.cache}
            options={CACHE_OPTIONS}
            onChange={(value) => onFilter("cache", value)}
          />
        )}
        <FilterSelect
          label="Filter by Published or draft"
          className="w-40"
          value={targetValue(target.selected)}
          options={targetOptions(target)}
          onChange={onTarget}
        />
        <FilterSelect
          label="Filter by source"
          className="w-32"
          value={filters.source}
          options={SOURCE_OPTIONS}
          onChange={(value) => onFilter("source", value)}
        />
        {assistant ? null : (
          <FilterSelect
            label="Filter by refusal reason"
            className="w-40"
            value={filters.reason}
            options={REASON_OPTIONS}
            onChange={(value) => onFilter("reason", value)}
          />
        )}
        <Tabs
          value={filters.timeRange}
          onValueChange={(value) => {
            onFilter("range", value);
          }}
        >
          <TabsList
            aria-label="Time range"
            className="rounded-md border border-border bg-card p-0.5"
          >
            {ranges.map((range) => (
              <TabsTrigger
                key={range}
                value={range}
                className="m-0 h-6 rounded border-0 px-2 py-0 text-base data-[state=active]:bg-muted"
              >
                {range}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
    </div>
  );
}
