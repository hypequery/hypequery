import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import {
  RiInformationLine,
  RiAlertLine,
  RiCloseCircleLine,
  RiCheckboxCircleLine,
} from "@remixicon/react";
import { cn } from "@/lib/utils";

const calloutVariants = cva(
  "flex min-w-0 items-start gap-2 rounded-md border px-3 py-2 text-base leading-4 [&_p]:m-0",
  {
    variants: {
      variant: {
        info: "border-accent/20 bg-accent/5 text-foreground",
        warning: "border-amber-500/25 bg-amber-500/5 text-amber-900 dark:text-amber-200",
        destructive: "border-destructive/25 bg-destructive/5 text-destructive",
        success: "border-success/25 bg-success/5 text-emerald-800 dark:text-emerald-300",
      },
    },
    defaultVariants: { variant: "info" },
  },
);
const icons = {
  info: RiInformationLine,
  warning: RiAlertLine,
  destructive: RiCloseCircleLine,
  success: RiCheckboxCircleLine,
};

/** Compact, single-body notice. Actions can stay in the page's existing controls. */
export function Callout({
  className,
  variant = "info",
  children,
  role = "note",
  ...props
}: ComponentProps<"div"> & VariantProps<typeof calloutVariants>) {
  const Icon = icons[variant ?? "info"];
  return (
    <div role={role} className={cn(calloutVariants({ variant }), className)} {...props}>
      <Icon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}
