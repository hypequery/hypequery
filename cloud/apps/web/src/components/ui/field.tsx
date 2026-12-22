import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Label } from "./label";

/**
 * A labelled control outside a react-hook-form form: the label above, the
 * control, then an optional hint, spaced as `FormItem` spaces them. Use it
 * for every plain label-and-input pair so they all read the same.
 */
export function Field({
  id,
  label,
  hint,
  className,
  children,
}: {
  /** The control's id, which the label points at. */
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      {/* Block, so the spacing applies under it; margins skip inline boxes. */}
      <Label htmlFor={id} className="block text-base">
        {label}
      </Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
