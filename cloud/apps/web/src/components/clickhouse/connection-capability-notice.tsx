import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import type { ConnectionCapability } from "@hypequery/onboard-engine/connection-capabilities";
import type { ConnectionFix } from "@/lib/clickhouse/connection-fixes";

/**
 * Lists only grants proven missing. Unverifiable probes (older servers, network errors) are
 * not evidence of a problem, and the optional query-log grant is not shown here.
 */
export function ConnectionCapabilityNotice({
  capabilities,
}: {
  capabilities: readonly ConnectionCapability[];
}) {
  const missing = capabilities.filter(
    (capability) => capability.status === "missing" && capability.id !== "query-log",
  );
  if (!missing.length) return null;
  return (
    <section aria-label="Missing ClickHouse grants" className="space-y-3 text-base leading-relaxed">
      {missing.map((capability) => (
        <div key={`${capability.id}:${capability.target}`} className="space-y-2">
          <p>Grant needed for: {capability.disabledChecks.join("; ")}.</p>
          <CopyableCodeBlock
            label="Run as a ClickHouse administrator, then test again"
            code={capability.fix}
          />
        </div>
      ))}
    </section>
  );
}

export function ConnectionFixNotice({ fixes }: { fixes: readonly ConnectionFix[] }) {
  return (
    <div className="space-y-3 text-base">
      {fixes.map((fix) => (
        <div key={fix.title} className="space-y-2">
          <p className="font-medium">{fix.title}</p>
          <p className="text-muted-foreground">{fix.detail}</p>
          {fix.copy ? <CopyableCodeBlock label={fix.title} code={fix.copy} /> : null}
        </div>
      ))}
    </div>
  );
}
