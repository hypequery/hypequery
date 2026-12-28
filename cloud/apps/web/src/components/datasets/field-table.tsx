"use client";
import { useState } from "react";
import { useTable } from "@tanstack/react-table";
import { useDatasetHeading } from "./dataset-heading";
import {
  dataTableFeatures,
  type DataTableColumnDef as ColumnDef,
} from "@/components/ui/data-table-features";
import { SearchInput } from "@/components/ui/search-input";
import { DataTableView } from "@/components/ui/data-table";

export function FieldTable<T extends { readonly name: string }>({
  columns,
  data,
  kind,
}: {
  columns: ColumnDef<T>[];
  data: T[];
  kind: string;
}) {
  const [filter, setFilter] = useState("");
  const heading = useDatasetHeading();
  const table = useTable({
    features: dataTableFeatures,
    manualPagination: true,
    data,
    columns,
    // Field names remain stable when filtering, sorting, or later editing other cells.
    getRowId: (row) => row.name,
    state: { globalFilter: filter },
    onGlobalFilterChange: setFilter,
    globalFilterFn: "includesString",
  });
  return (
    <div className="flex flex-col">
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-3">
        {heading}
        <div className="relative ml-auto w-full max-w-72">
          <SearchInput
            aria-label={`Filter ${kind}s`}
            placeholder={`Filter ${kind}s`}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
      </div>
      <DataTableView
        table={table}
        pageScrollable
        ariaLabel={`${kind}s`}
        emptyMessage={filter ? `No matching ${kind}s.` : `No ${kind}s.`}
        className="[&_table]:min-w-[900px]"
      />
    </div>
  );
}
