import { RiCheckLine as Check } from "@remixicon/react";

export type PublishedDatasetSummary = {
  readonly name: string;
  readonly description: string | null;
  readonly measures: number;
  readonly dimensions: number;
  readonly scopedBy: string | null;
  /** Where the gateway serves it, from the registry; null when it has no endpoint. */
  readonly path: string | null;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "Published": what went live, shown once after the first publish from onboarding. */
export function PublishedCard({
  host,
  datasets,
}: {
  host: string | null;
  datasets: readonly PublishedDatasetSummary[];
}) {
  const scopes = [...new Set(datasets.map((dataset) => dataset.scopedBy).filter(Boolean))];
  return (
    <section
      aria-label="Published"
      className="overflow-hidden rounded-xl border border-success/40 bg-card"
    >
      <header className="flex flex-wrap items-center gap-2.5 bg-success-soft px-3.5 py-2.5">
        <Check aria-hidden className="size-4 text-success" />
        <h3 className="text-lg font-semibold text-success">Published</h3>
        {host ? (
          <code className="ml-auto truncate font-mono text-base text-success">{host}</code>
        ) : null}
      </header>
      <ul>
        {datasets.map((dataset) => (
          <li
            key={dataset.name}
            className="grid grid-cols-[minmax(0,8rem)_1fr] items-center gap-x-4 border-t border-border/60 px-3.5 py-2.5 text-base sm:grid-cols-[minmax(0,8rem)_1fr_auto]"
          >
            <code className="truncate font-mono font-semibold">{dataset.name}</code>
            <span className="truncate text-muted-foreground">{dataset.description}</span>
            <span className="col-span-2 font-mono text-base text-muted-foreground sm:col-span-1">
              {plural(dataset.measures, "measure")} · {plural(dataset.dimensions, "dim")}
            </span>
          </li>
        ))}
      </ul>
      {scopes.length ? (
        <p className="border-t border-border/60 px-3.5 py-2.5 text-base text-muted-foreground">
          Scoped by tenant: <code className="font-mono">{scopes.join(", ")}</code>.
        </p>
      ) : null}
    </section>
  );
}
