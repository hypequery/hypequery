import type { DiscoveredTable } from "./introspection";
import { tableNameOf } from "./table-ref";

/**
 * The column that names each row of this table by convention: `id`, or the
 * singular table name plus `_id` (`orders.order_id`, `events.event_id`).
 * A name, not proof: retried or duplicated rows can repeat it.
 */
export function ownIdColumn(table: DiscoveredTable): string | undefined {
  const singular = tableNameOf(table.name).replace(/ies$/, "y").replace(/s$/, "");
  return ["id", `${singular}_id`].find((name) =>
    table.columns.some((column) => column.name === name && column.supported),
  );
}

/** Event tables can hold retried deliveries of one event; their id column shows it (M6). */
export function eventIdColumn(table: DiscoveredTable): string | undefined {
  if (!/event/i.test(table.name)) return undefined;
  return (
    ["event_id"].find((name) =>
      table.columns.some((column) => column.name === name && column.supported),
    ) ?? ownIdColumn(table)
  );
}
