"use client";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { MeasureComputes } from "@/components/semantic-draft/checks/measure-summary";
import {
  dimensionRows,
  measureRows,
  type DimensionRow,
  type MeasureRow,
} from "@/components/datasets/model-table";
import type { HeldMeasure } from "@/lib/semantic-draft/eligibility/partial-selection";
import { unverifiedReason } from "../checks/use-auto-staging";
import { HeldReason } from "../checks/held-reason";
import { plainHeldReason } from "@/lib/semantic-draft/checks/held-reasons";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
type Status = { label: string; tone: string; why: string | null };
type ReviewedMeasure = { row: MeasureRow; state: Status };

/** A measure's publish state in review: ready, unverified (with why) or held (with why). */
function status(held: HeldMeasure | undefined): Status {
  if (!held) return { label: "Ready", tone: "text-success", why: null };
  if (held.confirmable)
    return { label: "Unverified", tone: "text-draft", why: unverifiedReason(held.reasons) };
  return {
    label: "Held",
    tone: "text-destructive",
    why: [...new Set(held.reasons.map(plainHeldReason))].join("; ").replace(/\.?$/, "."),
  };
}

const TOP = { className: "align-top" };

const measureColumns: ColumnDef<ReviewedMeasure>[] = [
  {
    id: "measure",
    header: "Measure",
    cell: ({ row: { original } }) => (
      <>
        <span className="block font-medium">{original.row.label}</span>
        {original.row.description ? (
          <span className="block max-w-80 text-base text-muted-foreground">
            {original.row.description}
          </span>
        ) : null}
      </>
    ),
    meta: TOP,
  },
  {
    id: "definition",
    header: "Definition",
    cell: ({ row }) => <MeasureComputes row={row.original.row} />,
    meta: TOP,
  },
];

const statusColumn: ColumnDef<ReviewedMeasure> = {
  id: "status",
  header: "Status",
  cell: ({ row: { original } }) =>
    original.state.label !== "Ready" ? (
      <>
        <span className={`block text-base font-medium ${original.state.tone}`}>
          {original.state.label}
        </span>
        {original.state.why ? (
          <span className="block max-w-64 text-base text-muted-foreground">
            <HeldReason text={original.state.why} />
          </span>
        ) : null}
      </>
    ) : null,
  meta: TOP,
};

const dimensionColumns: ColumnDef<DimensionRow>[] = [
  {
    id: "dimension",
    header: "Dimension",
    cell: ({ row }) => (
      <>
        <span className="block font-medium">{row.original.label}</span>
        {row.original.description ? (
          <span className="block text-base text-muted-foreground">{row.original.description}</span>
        ) : null}
      </>
    ),
    meta: TOP,
  },
  {
    id: "column",
    header: "Column",
    cell: ({ row }) => <code className="text-base">{row.original.column}</code>,
    meta: TOP,
  },
  {
    id: "type",
    header: "Type",
    cell: ({ row }) => row.original.type,
    meta: { className: "align-top text-base text-muted-foreground" },
  },
];

/**
 * Everything a new dataset publishes, so it can be reviewed field by field:
 * measures with their definitions and verification, then dimensions.
 */
export function DatasetContents({
  dataset,
  held,
}: {
  dataset: Dataset;
  held: readonly HeldMeasure[];
}) {
  const measures = measureRows(dataset).map((row) => ({
    row,
    state: status(held.find((item) => item.dataset === dataset.name && item.measure === row.name)),
  }));
  const dimensions = dimensionRows(dataset);
  // Only when something isn't ready: a column of "Ready" says nothing.
  const someNotReady = measures.some((measure) => measure.state.label !== "Ready");
  return (
    <div className="space-y-5 text-base">
      {dataset.description ? <p className="text-muted-foreground">{dataset.description}</p> : null}
      <section aria-label="Measures" className="space-y-2">
        <h3 className="text-base font-semibold text-muted-foreground">
          Measures · {measures.length}
        </h3>
        <DataTable
          columns={someNotReady ? [...measureColumns, statusColumn] : measureColumns}
          data={measures}
          pageSize="all"
          getRowId={(measure) => measure.row.name}
          ariaLabel="Measures"
          emptyMessage="No measures."
        />
      </section>
      <section aria-label="Dimensions" className="space-y-2">
        <h3 className="text-base font-semibold text-muted-foreground">
          Dimensions · {dimensions.length}
        </h3>
        <DataTable
          columns={dimensionColumns}
          data={dimensions}
          pageSize="all"
          getRowId={(row) => row.name}
          ariaLabel="Dimensions"
          emptyMessage="No dimensions."
        />
      </section>
    </div>
  );
}
