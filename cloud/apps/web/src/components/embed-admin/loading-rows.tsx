import { Skeleton } from "@/components/ui/skeleton";

/** A list loading: plain rows on the page, with no card around them. */
export function LoadingRows({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="space-y-2">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} aria-hidden="true" className="h-9 w-full" />
      ))}
    </div>
  );
}
