import { Skeleton } from "@/components/ui/skeleton";

export function OnboardingFormSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <div role="status" aria-label="Loading form">
      <span className="sr-only">Loading…</span>
      <div className="mt-9 grid gap-5 sm:grid-cols-2">
        {Array.from({ length: fields }, (_, item) => (
          <div key={item} className="space-y-2.5">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-3 w-44 max-w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="mt-7 h-4 w-72 max-w-full" />
      <Skeleton className="ml-auto mt-7 h-10 w-28" />
    </div>
  );
}
