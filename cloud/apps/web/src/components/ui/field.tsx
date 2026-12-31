import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { InfoTip } from "./info-tip";
import { Label } from "./label";

/**
 * A labelled control outside a react-hook-form form: the label above, the
 * control, then an optional hint, spaced as `FormItem` spaces them. Use it
 * for every plain label-and-input pair so they all read the same.
 */
export function Field({
  id,
  label,
  info,
  hint,
  className,
  children,
}: {
  /** The control's id, which the label points at. */
  id: string;
  label: string;
  /** What the setting does, behind an info icon beside the label. */
  info?: ReactNode;
  /** One short line under the control; anything longer belongs in `info`. */
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      {/* Block, so the spacing applies under it; margins skip inline boxes. */}
      <div className="flex items-center gap-1.5">
        <Label htmlFor={id} className="block text-base">
          {label}
        </Label>
        {info ? <InfoTip about={label.toLowerCase()}>{info}</InfoTip> : null}
      </div>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
