import { RiAlertLine as TriangleAlert } from "@remixicon/react";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import type { ReadonlyAccessReport } from "@hypequery/onboard-engine/access-profile";

/**
 * Shown when the tested user has `readonly = 1` and its profile leaves some of
 * the app's protections out. Such a user refuses every per-query setting, so
 * hypequery can only rely on what the profile itself enforces. A warning, not a
 * gate: queries still work, and saving is the customer's call.
 */
export function ReadonlyRiskNotice({ access }: { access: ReadonlyAccessReport }) {
  return (
    <section
      aria-labelledby="readonly-risk-title"
      className="space-y-4 border border-amber-500/25 bg-amber-500/[0.055] px-3.5 py-3.5 text-base leading-relaxed"
    >
      <div className="flex gap-3">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div>
          <h2 id="readonly-risk-title" className="font-medium text-foreground">
            This user has readonly = 1, so hypequery can&apos;t apply its query protections
          </h2>
          <p className="mt-1 text-muted-foreground">
            ClickHouse blocks a <code className="font-mono">readonly = 1</code> user from changing
            any query setting, so hypequery sends none and relies on this user&apos;s profile.
            Queries will still run, and you can continue, but your profile leaves out:
          </p>
        </div>
      </div>

      <ul className="space-y-2.5 pl-7">
        {access.risks.map((risk) => (
          <li key={risk.id}>
            <p className="font-medium text-foreground">{risk.title}</p>
            <p className="text-muted-foreground">{risk.detail}</p>
          </li>
        ))}
      </ul>

      <div className="space-y-2 pl-7">
        <p className="font-medium text-foreground">To keep every protection:</p>
        <p className="text-muted-foreground">
          Switch this user to <code className="font-mono">readonly = 2</code>. It still blocks
          writes but lets hypequery set its own limits on every query, and the{" "}
          <code className="font-mono">MAX</code> values stop any query from loosening them. Run
          this, then test again. If this user was created with its own{" "}
          <code className="font-mono">readonly</code> setting, clear it first (
          <code className="font-mono">ALTER USER … SETTINGS NONE</code>), or it overrides the
          profile.
        </p>
        {access.profileFix ? (
          <CopyableCodeBlock
            label="ClickHouse SQL"
            language="sql"
            code={access.profileFix}
            className="mt-2"
          />
        ) : null}
      </div>
    </section>
  );
}
