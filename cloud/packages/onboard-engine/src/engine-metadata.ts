/** Metadata is untrusted text, never SQL that the app executes. */
export type EngineMetadata = {
  readonly family: string;
  readonly versionColumn?: string;
  readonly deletedColumn?: string;
  readonly signColumn?: string;
  readonly summingColumns?: readonly string[];
  /** A materialized view's `TO` table in the same database: where its rows are stored. */
  readonly target?: string;
  /** A materialized view's source table, when its SELECT reads one table (no joins or unions). */
  readonly source?: string;
  readonly distributed?: {
    readonly database: string;
    readonly table: string;
    readonly shardingKey?: string;
  };
};

/** Splits engine arguments without splitting tuples, functions or quoted commas. */
function splitArguments(text: string): string[] | undefined {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) {
        if (text[i + 1] === quote) i++;
        else quote = "";
      }
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") {
      if (--depth < 0) return undefined;
    } else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth || quote) return undefined;
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

function identifier(value: string | undefined): string | undefined {
  if (!value) return undefined;
  // Engine columns are identifiers, never string literals or expressions.
  const plain = value.replace(/^`((?:[^`]|``)+)`$/, (_, name: string) =>
    name.replaceAll("``", "`"),
  );
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(plain) ? plain : undefined;
}

function literalOrIdentifier(value: string | undefined) {
  if (!value) return undefined;
  return (
    identifier(value) ?? (/^'[A-Za-z_][A-Za-z0-9_]*'$/.test(value) ? value.slice(1, -1) : undefined)
  );
}

/**
 * Parses modern engine syntax only. Unknown/deprecated signatures retain their
 * family, but never acquire guessed column semantics. Replication arguments
 * are present in engine_full on the app and can be omitted with default paths.
 */
export function parseEngineMetadata(engine: string, engineFull: string): EngineMetadata {
  const family = engine.replace(/^(?:Replicated|Shared)/, "");
  const result: EngineMetadata = { family };
  const prefix = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*/.exec(engineFull);
  if (!prefix || prefix[1] !== engine) return result;
  const rest = engineFull.slice(prefix[0].length);
  if (!rest.startsWith("(")) return result;
  // Find the matching close without confusing parentheses in strings.
  let depth = 0;
  let quote = "";
  let end = -1;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) {
        if (rest[i + 1] === quote) i++;
        else quote = "";
      }
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) {
      end = i;
      break;
    }
  }
  if (end < 0) return result;
  let args = splitArguments(rest.slice(1, end));
  if (!args) return result;
  if (/^(?:Replicated|Shared)/.test(engine) && args[0]?.startsWith("'")) {
    if (!args[1]?.startsWith("'")) return result;
    args = args.slice(2);
  }
  switch (family) {
    case "ReplacingMergeTree": {
      if (args.length > 2) return result;
      const versionColumn = identifier(args[0]);
      const deletedColumn = identifier(args[1]);
      return {
        ...result,
        ...(versionColumn ? { versionColumn } : {}),
        ...(versionColumn && deletedColumn ? { deletedColumn } : {}),
      };
    }
    case "CollapsingMergeTree":
    case "VersionedCollapsingMergeTree": {
      if (args.length !== (family === "CollapsingMergeTree" ? 1 : 2)) return result;
      const signColumn = identifier(args[0]);
      const versionColumn = identifier(args[1]);
      return {
        ...result,
        ...(signColumn ? { signColumn } : {}),
        ...(versionColumn ? { versionColumn } : {}),
      };
    }
    case "SummingMergeTree": {
      if (args.length !== 1) return result;
      const arg = args[0]!;
      const columns = splitArguments(
        arg.startsWith("(") && arg.endsWith(")") ? arg.slice(1, -1) : arg,
      );
      const names = columns?.map(identifier);
      return names?.every((name): name is string => name !== undefined)
        ? { ...result, summingColumns: names }
        : result;
    }
    case "Distributed": {
      if (args.length < 3 || args.length > 5) return result;
      const database = literalOrIdentifier(args[1]);
      const table = literalOrIdentifier(args[2]);
      return database && table
        ? {
            ...result,
            distributed: { database, table, ...(args[3] ? { shardingKey: args[3] } : {}) },
          }
        : result;
    }
    default:
      return result;
  }
}

/** Top-level table TTL only; column TTLs live in the CREATE definition. */
export function tableTtl(engineFull: string): string | undefined {
  // Mask quoted content and nested expressions so keyword-like literals don't
  // start/end a clause. Preserve positions for slicing the original text.
  let depth = 0;
  let quote = "";
  let visible = "";
  for (let i = 0; i < engineFull.length; i++) {
    const c = engineFull[i]!;
    if (quote) {
      visible += " ";
      if (c === "\\" || (c === quote && engineFull[i + 1] === quote)) {
        visible += " ";
        i++;
      } else if (c === quote) quote = "";
    } else if (c === "'" || c === '"' || c === "`") {
      quote = c;
      visible += " ";
    } else if (c === "(") {
      depth++;
      visible += " ";
    } else if (c === ")") {
      depth--;
      visible += " ";
    } else visible += depth === 0 ? c : " ";
  }
  // ClickHouse prints clause keywords in upper case, so a column named `ttl`
  // or `comment` (unquoted in engine_full) is not mistaken for a clause.
  const ttl = /\bTTL\b/.exec(visible);
  if (!ttl) return undefined;
  const start = ttl.index + ttl[0].length;
  const end = /\b(?:SETTINGS|COMMENT)\b/.exec(visible.slice(start));
  return engineFull.slice(start, end ? start + end.index : undefined).trim() || undefined;
}
