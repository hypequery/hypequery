import type { ProtocolDatasetSource } from "@hypequery/protocol";
import { parseSource } from "@hypequery/onboard-engine/table-ref";
import { SQL_SOURCE_LABEL } from "@/lib/datasets/dataset-source";
import { cn } from "@/lib/utils";

const badgeClass =
  "inline-flex shrink-0 whitespace-nowrap rounded-md bg-bg-alt px-1.5 py-0.5 font-mono text-xs text-muted-foreground";

/** The database a source names, or undefined when it reads the connection's default. */
export function sourceDatabase(source: string) {
  return parseSource(source)?.database;
}

/**
 * The database a dataset reads, when its source names one (decision 0018). A
 * bare source reads the connection's default database and shows no badge, so
 * single-database projects look unchanged. A SQL source (RFC 0028) reads a
 * query, not one table: its badge says so instead. `inline` is for a badge
 * inside another control, like the current-rows badge.
 */
export function DatabaseBadge({
  source,
  inline = false,
  className,
}: {
  source: ProtocolDatasetSource;
  inline?: boolean;
  className?: string;
}) {
  if (typeof source !== "string")
    return (
      <span
        data-slot="database-badge"
        title="Reads the results of a SQL query, edited in code"
        className={cn(badgeClass, inline && "px-1 py-0 text-xs", className)}
      >
        {SQL_SOURCE_LABEL}
      </span>
    );
  const database = sourceDatabase(source);
  if (!database) return null;
  return (
    <span
      data-slot="database-badge"
      title={`Reads ${source} from the ${database} database`}
      className={cn(badgeClass, inline && "px-1 py-0 text-xs", className)}
    >
      <span className="sr-only">Database: </span>
      {database}
    </span>
  );
}
