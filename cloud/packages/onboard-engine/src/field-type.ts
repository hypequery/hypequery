import {
  isProtocolAggregateStateFunction,
  type ProtocolAggregateStateFunction,
  type ProtocolDatasetFieldType,
} from "@hypequery/protocol";

/**
 * `SimpleAggregateFunction(fn, T)` stores plain `T` values, partial results of
 * `fn`, unlike `AggregateFunction`'s opaque states. Re-applying `fn` across
 * unmerged rows gives the merged result, so the column reads as `T`.
 */
export function simpleAggregateOf(clickHouseType: string) {
  const match = /^SimpleAggregateFunction\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*(.+)\)$/.exec(
    clickHouseType.trim(),
  );
  return match ? { fn: match[1]!, type: match[2]!.trim() } : null;
}

/**
 * The function whose states an `AggregateFunction(fn, …)` column stores, when a
 * merge measure can finalize them (Core RFC 0022). Null for any other
 * column, and for parametric states such as `quantile(0.9)`.
 */
export function mergeableStateOf(clickHouseType: string): ProtocolAggregateStateFunction | null {
  const match = /^AggregateFunction\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,/.exec(clickHouseType.trim());
  return match && isProtocolAggregateStateFunction(match[1]) ? match[1] : null;
}

/** Maps a ClickHouse column type to a protocol field type, or null if unsupported. */
export function protocolTypeOf(clickHouseType: string): ProtocolDatasetFieldType | null {
  const simple = simpleAggregateOf(clickHouseType);
  let type = simple ? simple.type : clickHouseType.trim();
  for (;;) {
    const wrapped = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(type);
    if (!wrapped) break;
    type = wrapped[1]!.trim();
  }
  if (/^(?:U?Int\d+|Float\d+|Decimal\d*)(?:\(.*\))?$/.test(type)) return "number";
  if (/^(?:Date|Date32|DateTime|DateTime64)(?:\(.*\))?$/.test(type)) return "timestamp";
  if (type === "Bool") return "boolean";
  if (/^(?:String|FixedString|UUID|Enum\d*|IPv4|IPv6)(?:\(.*\))?$/.test(type)) return "string";
  return null;
}
