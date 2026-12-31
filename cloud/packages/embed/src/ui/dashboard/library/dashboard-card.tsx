import type { ReactNode } from "react";
import { ErrorNotice } from "../../error-notice";
import { cn } from "../../utils";

/** What a dashboards list card shows of a dashboard. */
export type DashboardCardData = {
  readonly id: string;
  readonly title: string;
  /** Each tile's chart type, in order, for the sketch. */
  readonly tileTypes: readonly string[];
  readonly updatedAt: string;
  /** The person's own (theirs to rename, share and delete). */
  readonly mine: boolean;
  readonly shared: boolean;
  /** Tiles that can't run, for the card's badge. */
  readonly brokenTileCount?: number;
};

/** "edited 1 hour ago", then a date once it is over a week old. */
export function editedLabel(value: string, now: number | null) {
  const date = new Date(value);
  const seconds = now === null ? Infinity : Math.max(0, Math.round((now - date.getTime()) / 1_000));
  if (seconds < 60) return "edited just now";
  const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (seconds < 3_600) return `edited ${relative.format(-Math.floor(seconds / 60), "minute")}`;
  if (seconds < 86_400) return `edited ${relative.format(-Math.floor(seconds / 3_600), "hour")}`;
  if (seconds < 7 * 86_400)
    return `edited ${relative.format(-Math.floor(seconds / 86_400), "day")}`;
  const sameYear = now !== null && new Date(now).getUTCFullYear() === date.getUTCFullYear();
  return `edited ${new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" as const }),
    timeZone: "UTC",
  }).format(date)}`;
}

/** "3 tiles", or "No tiles". */
export function tileCountLabel(tileTypes: readonly string[]) {
  const tiles = tileTypes.length;
  return tiles ? `${tiles} ${tiles === 1 ? "tile" : "tiles"}` : "No tiles";
}

/** The card's link: an anchor in the app, a button in the embed. */
export type DashboardCardLink = (props: {
  readonly className: string;
  readonly children: ReactNode;
}) => ReactNode;

/**
 * A dashboards list card: a sketch of the first tiles, the
 * title, a line of meta and who shares it, opening the dashboard. Its "…"
 * menu sits beside the link rather than inside it.
 */
export function DashboardCard({
  dashboard,
  meta,
  sharing,
  tags,
  link,
  actions,
  error,
}: {
  dashboard: Pick<DashboardCardData, "id" | "title" | "tileTypes" | "brokenTileCount">;
  /** e.g. "3 tiles · Luke R. · edited 1 hour ago". */
  meta: string;
  /** e.g. "Shared", or "Shared by Sam K."; null when it isn't. */
  sharing?: string | null;
  /** Its tags, where the host has them (the app). */
  tags?: ReactNode;
  link: DashboardCardLink;
  actions?: ReactNode;
  /** Why the last rename or delete failed. */
  error?: string | null;
}) {
  return (
    <div className="group relative flex flex-col">
      {link({
        className:
          "flex flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card text-left outline-none transition-colors hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
        children: (
          <>
            <DashboardPreview tileTypes={dashboard.tileTypes} seed={dashboard.id} />
            <div className="flex flex-col gap-1.5 px-3.5 pb-3.5 pt-3">
              <span className="truncate text-lg font-semibold text-foreground">
                {dashboard.title}
              </span>
              <span className="text-base text-muted-foreground">{meta}</span>
              {sharing ? <span className="text-base text-muted-foreground">{sharing}</span> : null}
              {tags}
              {dashboard.brokenTileCount ? (
                <span className="text-base font-medium text-destructive">
                  {dashboard.brokenTileCount} broken{" "}
                  {dashboard.brokenTileCount === 1 ? "tile" : "tiles"}
                </span>
              ) : null}
              {error ? <ErrorNotice message={error} /> : null}
            </div>
          </>
        ),
      })}
      {actions ? <div className="absolute right-2 top-2">{actions}</div> : null}
    </div>
  );
}

const LINES = [
  [40, 46, 44, 55, 60, 58, 70, 76, 84],
  [70, 66, 68, 62, 64, 58, 60, 56, 54],
  [50, 62, 48, 58, 44, 50, 40, 46, 38],
  [30, 36, 40, 46, 44, 52, 58, 62, 66],
];
const BARS = [
  [92, 70, 44],
  [80, 74, 50],
  [70, 60, 40],
  [88, 64, 52],
];

/** A stable small number per dashboard, so each card's sketch differs a little. */
function variant(seed: string) {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % LINES.length;
}

function linePath(points: number[]) {
  return `M${points
    .map(
      (value, index) => `${((index / (points.length - 1)) * 100).toFixed(1)} ${40 - value * 0.36}`,
    )
    .join(" L")}`;
}

function Block({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn("min-h-0 rounded-[5px] bg-card p-1.5", className)}>{children}</div>;
}

/** The theme's series colours: `--chart-*`, as the charts draw them. */
const series = (index: number) => `var(--chart-${(index % 8) + 1})`;

function Glyph({ type, shape, color }: { type: string; shape: number; color: number }) {
  if (type === "kpi")
    return (
      <Block className="px-[7px]">
        <div className="h-1 w-1/2 rounded-sm bg-border" />
        <div className="mt-[5px] h-[7px] w-2/3 rounded-sm bg-primary/80" />
      </Block>
    );
  if (type === "line" || type === "area") {
    const path = linePath(LINES[shape]!);
    return (
      <Block>
        <svg
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
          className="size-full"
          style={{ color: series(color) }}
        >
          {type === "area" ? (
            <path d={`${path} L100 40 L0 40 Z`} className="fill-current opacity-15" />
          ) : null}
          <path
            d={path}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </Block>
    );
  }
  if (type === "table")
    return (
      <Block className="flex flex-col justify-center gap-[5px] px-[7px]">
        <div className="h-1 w-full rounded-sm bg-border-strong" />
        {[0, 1, 2].map((row) => (
          <div key={row} className="h-1 w-full rounded-sm bg-border" />
        ))}
      </Block>
    );
  return (
    <Block className="flex flex-col justify-center gap-[5px] px-[7px]">
      {BARS[shape]!.map((width, index) => (
        <div
          key={index}
          className="h-1.5 rounded-r-sm opacity-90"
          style={{ width: `${width}%`, backgroundColor: series(color + index) }}
        />
      ))}
    </Block>
  );
}

/**
 * A decorative sketch of the dashboard's first tiles: KPIs along the top,
 * then up to two charts, drawn from each tile's chart type.
 */
export function DashboardPreview({
  tileTypes,
  seed,
}: {
  tileTypes: readonly string[];
  seed: string;
}) {
  const shape = variant(seed);
  const kpis = tileTypes.filter((type) => type === "kpi").slice(0, 2);
  const charts = tileTypes.filter((type) => type !== "kpi").slice(0, kpis.length ? 2 : 4);
  return (
    <div
      aria-hidden="true"
      className={cn(
        "grid h-[120px] grid-cols-2 gap-1.5 border-b border-border bg-bg-alt p-3",
        kpis.length && charts.length ? "grid-rows-[30px_1fr]" : "auto-rows-fr",
      )}
    >
      {tileTypes.length ? (
        <>
          {kpis.map((type, index) => (
            <Glyph key={`kpi-${index}`} type={type} shape={shape} color={0} />
          ))}
          {kpis.length === 1 && charts.length ? <div /> : null}
          {charts.map((type, index) => (
            <Glyph
              key={`chart-${index}`}
              type={type}
              shape={(shape + index) % LINES.length}
              color={index}
            />
          ))}
        </>
      ) : (
        <div className="col-span-2 rounded-[5px] border border-dashed border-border-strong" />
      )}
    </div>
  );
}
