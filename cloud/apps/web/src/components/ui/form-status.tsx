import { cn } from "@/lib/utils";

/** How a save went, beside its button: an alert when it failed, else announced politely. */
export function FormStatus({
  error,
  success,
  className,
}: {
  error?: string | null;
  success?: string | null;
  className?: string;
}) {
  const text = error || success;
  if (!text) return null;
  return (
    <p
      role={error ? "alert" : "status"}
      className={cn("text-base", error ? "text-destructive" : "text-success", className)}
    >
      {text}
    </p>
  );
}
