import { Skeleton } from "@/components/ui/skeleton";

/** A few placeholder entries while a document section loads. */
export function DocumentSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    // Lines of text, not boxes: loading looks like the page it becomes, not a stack of cards.
    <div role="status" aria-label={label} aria-busy="true" className="space-y-5">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="space-y-2 motion-reduce:[&_*]:animate-none">
          <Skeleton className="h-4 w-2/3 max-w-md" />
          <Skeleton className="h-3 w-full max-w-xl" />
          <Skeleton className="h-3 w-1/2 max-w-sm" />
        </div>
      ))}
    </div>
  );
}
