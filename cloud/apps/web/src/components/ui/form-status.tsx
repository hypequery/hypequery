import { cn } from "@/lib/utils";

/** Why a save failed, beside its button. A save that worked is a toast. */
export function FormStatus({ error, className }: { error?: string | null; className?: string }) {
  if (!error) return null;
  return (
    <p role="alert" className={cn("text-base text-destructive", className)}>
      {error}
    </p>
  );
}
