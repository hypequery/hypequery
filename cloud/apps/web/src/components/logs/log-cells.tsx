import Link from "next/link";
import { ALL_CUSTOMERS_TENANT, tenantLabel } from "@/lib/request-logs/model";

/** Names the draft that served a request, so staging traffic stands out. */
export function DraftBadge({ name }: { name: string | undefined }) {
  return (
    <span
      className="max-w-32 truncate rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-base font-medium text-amber-700 dark:text-amber-400"
      title={name ? `Draft ${name}` : "Draft"}
    >
      {name ?? "Draft"}
    </span>
  );
}

/** The customer a request was scoped to, linking to Logs filtered to them. */
export function TenantName({
  tenantId,
  tenantHref,
}: {
  tenantId: string;
  tenantHref?: (tenantId: string) => string;
}) {
  if (tenantId === ALL_CUSTOMERS_TENANT) return <span>{tenantLabel(tenantId)}</span>;
  if (!tenantHref) return <span className="font-mono">{tenantId}</span>;
  return (
    <Link href={tenantHref(tenantId)} className="font-mono hover:underline">
      {tenantId}
    </Link>
  );
}
